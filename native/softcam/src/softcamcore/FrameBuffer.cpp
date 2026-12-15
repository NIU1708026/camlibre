#include "FrameBuffer.h"

#include <windows.h>
#include <cmath>
#include <cstring>


namespace softcam {


const char NamedMutexName[] = "CamLibre Softcam/NamedMutex";
const char SharedMemoryName[] = "CamLibre Softcam/SharedMemory";
const char ReceiverSharedMemoryName[] = "CamLibre Softcam/ReceiverState";
const uint8_t ProtocolVersion = 2;
constexpr unsigned long LOCK_INIT_TIMEOUT_MS = 250;
constexpr unsigned long LOCK_FRAME_TIMEOUT_MS = 100;
constexpr unsigned long LOCK_STATUS_TIMEOUT_MS = 50;


struct FrameBuffer::Header
{
    uint32_t    m_image_offset;
    uint16_t    m_width;
    uint16_t    m_height;
    float       m_framerate;
    uint8_t     m_is_active;
    uint8_t     m_connected_min_version; // 0 or 1 or 2
    uint8_t     m_watchdog_sender_heartbeat;
    uint8_t     m_watchdog_receiver_heartbeat;
    uint64_t    m_frame_counter;
};

struct FrameBuffer::ReceiverState
{
    uint8_t     m_connected_min_version;
    uint8_t     m_watchdog_receiver_heartbeat;
    uint8_t     m_reserved[14];
};


FrameBuffer FrameBuffer::create(
                        int             width,
                        int             height,
                        float           framerate)
{
    FrameBuffer fb(NamedMutexName);

    if (!checkDimensions(width, height))
    {
        return fb;
    }
    if (!std::isfinite(framerate) || framerate < 0.0f)
    {
        return fb;
    }

    const uint32_t image_offset = sizeof(Header);
    const std::size_t image_size =
        static_cast<std::size_t>(width) * static_cast<std::size_t>(height) * 3;
    const auto shmem_size = calcMemorySize(static_cast<uint16_t>(width), static_cast<uint16_t>(height));

    fb.m_shmem = SharedMemory::create(SharedMemoryName, shmem_size);
    fb.m_recv_shmem = SharedMemory::create(ReceiverSharedMemoryName, sizeof(ReceiverState));
    if (!fb.m_shmem || !fb.m_recv_shmem ||
        fb.m_shmem.size() < static_cast<unsigned long>(image_offset + image_size) ||
        fb.m_recv_shmem.size() < sizeof(ReceiverState))
    {
        fb.release();
        return fb;
    }

    {
        NamedMutex::ScopedLock lock(fb.m_mutex, LOCK_INIT_TIMEOUT_MS);
        if (!lock)
        {
            fb.release();
            return fb;
        }

        auto* frame = fb.mutableHeader();
        auto* recv = fb.mutableReceiverState();
        if (!frame || !recv)
        {
            fb.release();
            return fb;
        }
        std::memset(frame, 0, sizeof(Header));
        std::memset(recv, 0, sizeof(ReceiverState));

        frame->m_image_offset = image_offset;
        frame->m_width = static_cast<uint16_t>(width);
        frame->m_height = static_cast<uint16_t>(height);
        frame->m_framerate = framerate;
        frame->m_is_active = 1;
        frame->m_connected_min_version = 0;
        frame->m_watchdog_sender_heartbeat = 0;
        frame->m_watchdog_receiver_heartbeat = 0;
        frame->m_frame_counter = 0;

        fb.m_width = width;
        fb.m_height = height;
        fb.m_framerate = framerate;
        fb.m_image_offset = image_offset;
        fb.m_image_size = image_size;

        auto mutex = fb.m_mutex;
        auto shmem = fb.m_shmem;
        auto recv_shmem = fb.m_recv_shmem;

        fb.m_sender_watchdog = Watchdog::createHeartbeat(
            WATCHDOG_HEARTBEAT_INTERVAL,
            [mutex, shmem]() mutable
            {
                NamedMutex::ScopedLock wl(mutex, LOCK_STATUS_TIMEOUT_MS);
                if (wl)
                {
                    auto* hdr = static_cast<Header*>(shmem.get());
                    if (hdr)
                    {
                        hdr->m_watchdog_sender_heartbeat += 1;
                    }
                }
            });

        unsigned last_hb = 0;
        fb.m_receiver_watchdog = Watchdog::createMonitor(
            WATCHDOG_MONITOR_INTERVAL,
            WATCHDOG_TIMEOUT,
            [mutex, shmem, recv_shmem, last_hb]() mutable
            {
                NamedMutex::ScopedLock wl(mutex, LOCK_STATUS_TIMEOUT_MS);
                if (wl)
                {
                    const auto* hdr = static_cast<const Header*>(shmem.cget());
                    const auto* rs = static_cast<const ReceiverState*>(recv_shmem.cget());
                    unsigned hb = 0;
                    if (rs) hb += rs->m_watchdog_receiver_heartbeat;
                    if (hdr) hb += hdr->m_watchdog_receiver_heartbeat;
                    last_hb = hb;
                }
                return last_hb;
            });
    }
    return fb;
}

FrameBuffer FrameBuffer::open()
{
    FrameBuffer fb(NamedMutexName);

    // Receivers map the frame buffer strictly read-only (FILE_MAP_READ).
    fb.m_shmem = SharedMemory::open(SharedMemoryName, false);
    if (!fb.m_shmem)
    {
        return fb;
    }
    fb.m_recv_shmem = SharedMemory::open(ReceiverSharedMemoryName, true);
    if (fb.m_recv_shmem && fb.m_recv_shmem.size() < sizeof(ReceiverState))
    {
        fb.m_recv_shmem = {};
    }

    {
        NamedMutex::ScopedLock lock(fb.m_mutex, LOCK_INIT_TIMEOUT_MS);
        if (!lock)
        {
            fb.release();
            return fb;
        }

        const std::size_t size = static_cast<std::size_t>(fb.m_shmem.size());
        if (size < sizeof(Header) || !fb.constHeader())
        {
            fb.release();
            return fb;
        }

        // Single atomic copy of header fields onto the stack to eliminate TOCTOU.
        const Header h = *fb.constHeader();
        if (!checkDimensions(h.m_width, h.m_height) ||
            !std::isfinite(h.m_framerate) ||
            h.m_framerate < 0.0f)
        {
            fb.release();
            return fb;
        }
        const std::size_t image_size =
            static_cast<std::size_t>(h.m_width) * static_cast<std::size_t>(h.m_height) * 3;
        if (h.m_image_offset < sizeof(Header) ||
            size <= h.m_image_offset ||
            (size - h.m_image_offset) < image_size)
        {
            fb.release();
            return fb;
        }

        fb.m_width = h.m_width;
        fb.m_height = h.m_height;
        fb.m_framerate = h.m_framerate;
        fb.m_image_offset = h.m_image_offset;
        fb.m_image_size = image_size;

        auto mutex = fb.m_mutex;
        auto shmem = fb.m_shmem;
        unsigned last_sender_hb = h.m_watchdog_sender_heartbeat;

        fb.m_sender_watchdog = Watchdog::createMonitor(
            WATCHDOG_MONITOR_INTERVAL,
            WATCHDOG_TIMEOUT,
            [mutex, shmem, last_sender_hb]() mutable
            {
                NamedMutex::ScopedLock wl(mutex, LOCK_STATUS_TIMEOUT_MS);
                if (wl)
                {
                    const auto* hdr = static_cast<const Header*>(shmem.cget());
                    if (hdr)
                    {
                        last_sender_hb = hdr->m_watchdog_sender_heartbeat;
                    }
                }
                return last_sender_hb;
            });

        if (auto* recv = fb.mutableReceiverState())
        {
            if (0 == recv->m_connected_min_version ||
                ProtocolVersion <= recv->m_connected_min_version)
            {
                recv->m_connected_min_version = ProtocolVersion;
            }
            recv->m_watchdog_receiver_heartbeat += 1;

            auto recv_shmem = fb.m_recv_shmem;
            fb.m_receiver_watchdog = Watchdog::createHeartbeat(
                WATCHDOG_HEARTBEAT_INTERVAL,
                [mutex, recv_shmem]() mutable
                {
                    NamedMutex::ScopedLock wl(mutex, LOCK_STATUS_TIMEOUT_MS);
                    if (wl)
                    {
                        auto* rs = static_cast<ReceiverState*>(recv_shmem.get());
                        if (rs)
                        {
                            rs->m_watchdog_receiver_heartbeat += 1;
                        }
                    }
                });
        }
    }

    return fb;
}

FrameBuffer&
FrameBuffer::operator =(const FrameBuffer& fb)
{
    if (this == &fb)
    {
        return *this;
    }
    m_receiver_watchdog = {};
    m_sender_watchdog = {};
    m_recv_shmem = {};
    m_shmem = {};

    m_shmem = fb.m_shmem;
    m_recv_shmem = fb.m_recv_shmem;
    m_width = fb.m_width;
    m_height = fb.m_height;
    m_framerate = fb.m_framerate;
    m_image_offset = fb.m_image_offset;
    m_image_size = fb.m_image_size;
    m_sender_watchdog = fb.m_sender_watchdog;
    m_receiver_watchdog = fb.m_receiver_watchdog;
    return *this;
}

void* FrameBuffer::handle() const
{
    return const_cast<void*>(m_shmem.cget());
}

int FrameBuffer::width() const
{
    return m_shmem ? m_width : 0;
}

int FrameBuffer::height() const
{
    return m_shmem ? m_height : 0;
}

float FrameBuffer::framerate() const
{
    return m_shmem ? m_framerate : 0.0f;
}

uint64_t FrameBuffer::frameCounter() const
{
    if (!m_shmem) return 0;
    NamedMutex::ScopedLock lock(m_mutex, LOCK_STATUS_TIMEOUT_MS);
    if (!lock || !constHeader()) return 0;
    return constHeader()->m_frame_counter;
}

bool FrameBuffer::active() const
{
    if (!m_shmem) return false;
    NamedMutex::ScopedLock lock(m_mutex, LOCK_STATUS_TIMEOUT_MS);
    if (!lock || !constHeader()) return false;
    return constHeader()->m_is_active != 0;
}

bool FrameBuffer::connected() const
{
    if (!m_shmem) return false;
    NamedMutex::ScopedLock lock(m_mutex, LOCK_STATUS_TIMEOUT_MS);
    if (!lock) return false;

    uint8_t ver = 0;
    if (const auto* rs = constReceiverState())
    {
        ver = rs->m_connected_min_version;
    }
    if (0 == ver && constHeader())
    {
        ver = constHeader()->m_connected_min_version;
    }
    if (0 == ver)
    {
        return false;
    }
    if (1 == ver)
    {
        return true;
    }
    return m_receiver_watchdog.alive();
}

void FrameBuffer::deactivate()
{
    if (!m_shmem || !m_shmem.writable()) return;
    NamedMutex::ScopedLock lock(m_mutex, LOCK_INIT_TIMEOUT_MS);
    if (!lock || !mutableHeader()) return;
    mutableHeader()->m_is_active = 0;
}

void FrameBuffer::write(const void* image_bits)
{
    if (!m_shmem || !m_shmem.writable() || !image_bits || m_image_size == 0) return;

    const std::size_t shmem_bytes = static_cast<std::size_t>(m_shmem.size());
    if (m_image_offset < sizeof(Header) ||
        shmem_bytes <= m_image_offset ||
        (shmem_bytes - m_image_offset) < m_image_size)
    {
        return;
    }

    NamedMutex::ScopedLock lock(m_mutex, LOCK_FRAME_TIMEOUT_MS);
    if (!lock) return;

    auto* base = static_cast<std::uint8_t*>(m_shmem.get());
    auto* frame = mutableHeader();
    if (!base || !frame) return;

    std::memcpy(base + m_image_offset, image_bits, m_image_size);
    frame->m_frame_counter += 1;
}

void FrameBuffer::transferToDIB(void* image_bits, std::size_t dest_size, uint64_t* out_frame_counter)
{
    if (!out_frame_counter)
    {
        return;
    }
    if (!m_shmem || !image_bits || m_width <= 0 || m_height <= 0 || m_image_size == 0)
    {
        *out_frame_counter = 0;
        return;
    }

    const std::size_t shmem_bytes = static_cast<std::size_t>(m_shmem.size());
    if (m_image_offset < sizeof(Header) ||
        shmem_bytes <= m_image_offset ||
        (shmem_bytes - m_image_offset) < m_image_size)
    {
        *out_frame_counter = 0;
        return;
    }

    const std::size_t row_bytes = static_cast<std::size_t>(m_width) * 3;
    const std::size_t dst_stride = (row_bytes + 3u) & ~std::size_t(3u);
    const std::size_t required_dest = dst_stride * static_cast<std::size_t>(m_height);
    if (dest_size < required_dest)
    {
        *out_frame_counter = 0;
        return;
    }

    NamedMutex::ScopedLock lock(m_mutex, LOCK_FRAME_TIMEOUT_MS);
    if (!lock)
    {
        return;
    }

    const auto* base = static_cast<const std::uint8_t*>(m_shmem.cget());
    const auto* frame = constHeader();
    if (!base || !frame)
    {
        *out_frame_counter = 0;
        return;
    }

    const std::uint8_t* image = base + m_image_offset;
    auto* dest = static_cast<std::uint8_t*>(image_bits);
    for (int y = 0; y < m_height; y++)
    {
        const std::uint8_t* src = image + row_bytes * static_cast<std::size_t>(m_height - 1 - y);
        std::memcpy(dest, src, row_bytes);
        dest += dst_stride;
    }
    *out_frame_counter = frame->m_frame_counter;
}

void FrameBuffer::transferToDIB(void* image_bits, uint64_t* out_frame_counter)
{
    const std::size_t row_bytes = m_width > 0 ? static_cast<std::size_t>(m_width) * 3 : 0;
    const std::size_t dst_stride = (row_bytes + 3u) & ~std::size_t(3u);
    const std::size_t fallback_size = m_height > 0 ? dst_stride * static_cast<std::size_t>(m_height) : 0;
    transferToDIB(image_bits, fallback_size, out_frame_counter);
}

bool FrameBuffer::waitForNewFrame(uint64_t frame_counter, float time_out)
{
    if (!m_shmem) return false;
    Timer timer;
    while (active() && m_sender_watchdog.alive())
    {
        if (frameCounter() > frame_counter)
        {
            return true;
        }
        Timer::sleep(0.001f);
        if (0.0f < time_out && time_out <= timer.get())
        {
            return true;
        }
    }
    return false;
}

void FrameBuffer::release()
{
    m_receiver_watchdog.stop();
    m_sender_watchdog.stop();
    m_recv_shmem = SharedMemory{};
    m_shmem = SharedMemory{};
    m_width = 0;
    m_height = 0;
    m_framerate = 0.0f;
    m_image_offset = 0;
    m_image_size = 0;
}

FrameBuffer::Header* FrameBuffer::mutableHeader()
{
    return static_cast<Header*>(m_shmem.get());
}

const FrameBuffer::Header* FrameBuffer::constHeader() const
{
    return static_cast<const Header*>(m_shmem.cget());
}

FrameBuffer::ReceiverState* FrameBuffer::mutableReceiverState()
{
    return static_cast<ReceiverState*>(m_recv_shmem.get());
}

const FrameBuffer::ReceiverState* FrameBuffer::constReceiverState() const
{
    return static_cast<const ReceiverState*>(m_recv_shmem.cget());
}

bool FrameBuffer::checkDimensions(
                        int width,
                        int height)
{
    // We reject big numbers and numbers not multiple of four.
    // Too large pictures may exceed the 32-bit limit of DIBitmap and shared memory.
    // Sizes which are not multiple of four tend to cause problems in the subsequent
    // processes such as color conversion or compression in video applications.
    if (width < 1 || width > 16384 || width % 4 != 0 ||
        height < 1 || height > 16384 || height % 4 != 0)
    {
        return false;
    }
    return true;
}

uint32_t FrameBuffer::calcMemorySize(
                        uint16_t width,
                        uint16_t height)
{
    uint32_t header_size = sizeof(Header);
    uint32_t image_size = (uint32_t)width * height * 3;
    uint32_t shmem_size = header_size + image_size;
    return shmem_size;
}


} //namespace softcam
