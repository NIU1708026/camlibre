#include "Misc.h"

#include <windows.h>
#include <sddl.h>
#include <cmath>
#include <cassert>
#include <string>
#include <vector>


namespace softcam {

namespace {

/// Builds a SECURITY_ATTRIBUTES granting access strictly to SYSTEM and the current user SID,
/// with a Medium Mandatory Integrity label so normal (Medium) camera apps can still open
/// kernel objects even if CamLibre was started elevated right after installation.
class CurrentUserSecurity
{
 public:
    CurrentUserSecurity()
    {
        HANDLE token = nullptr;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token))
        {
            return;
        }
        DWORD needed = 0;
        GetTokenInformation(token, TokenUser, nullptr, 0, &needed);
        if (needed == 0)
        {
            CloseHandle(token);
            return;
        }
        std::vector<std::uint8_t> buffer(needed);
        if (!GetTokenInformation(token, TokenUser, buffer.data(), needed, &needed))
        {
            CloseHandle(token);
            return;
        }
        CloseHandle(token);

        PSID user_sid = reinterpret_cast<TOKEN_USER*>(buffer.data())->User.Sid;
        LPWSTR sid_str = nullptr;
        if (!ConvertSidToStringSidW(user_sid, &sid_str) || !sid_str)
        {
            return;
        }
        std::wstring base_dacl = L"D:P(A;;GA;;;SY)(A;;GA;;;" + std::wstring(sid_str) + L")";
        LocalFree(sid_str);

        std::wstring sddl_with_label = base_dacl + L"S:(ML;;NW;;;ME)";
        if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl_with_label.c_str(), SDDL_REVISION_1, &m_sd, nullptr))
        {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                base_dacl.c_str(), SDDL_REVISION_1, &m_sd, nullptr);
        }
        if (m_sd)
        {
            m_sa.nLength = sizeof(SECURITY_ATTRIBUTES);
            m_sa.lpSecurityDescriptor = m_sd;
            m_sa.bInheritHandle = FALSE;
        }
    }

    ~CurrentUserSecurity()
    {
        if (m_sd)
        {
            LocalFree(m_sd);
        }
    }

    CurrentUserSecurity(const CurrentUserSecurity&) = delete;
    CurrentUserSecurity& operator=(const CurrentUserSecurity&) = delete;

    bool valid() const { return m_sd != nullptr; }
    SECURITY_ATTRIBUTES* attributes() { return m_sd ? &m_sa : nullptr; }

 private:
    PSECURITY_DESCRIPTOR    m_sd = nullptr;
    SECURITY_ATTRIBUTES     m_sa{};
};

} // namespace


Timer::Timer()
{
    QueryPerformanceCounter((LARGE_INTEGER*)&m_clock);
    QueryPerformanceFrequency((LARGE_INTEGER*)&m_frequency);
}

float Timer::get()
{
    std::uint64_t now;
    QueryPerformanceCounter((LARGE_INTEGER*)&now);
    float elapsed = (float)((double)int64_t(now - m_clock) / (double)m_frequency);
    return elapsed;
}

void Timer::rewind(float delta)
{
    uint64_t delta_clock = (uint64_t)std::round(delta * (double)m_frequency);
    m_clock += delta_clock;
}

void Timer::reset()
{
    QueryPerformanceCounter((LARGE_INTEGER*)&m_clock);
}

void Timer::sleep(float seconds)
{
    if (seconds <= 0.0f)
    {
        return;
    }
    unsigned delay_msec = (unsigned)std::round(seconds * 1000.0f);
    if (delay_msec == 0)
    {
        delay_msec = 1;
    }
    HANDLE e = CreateEventA(nullptr, false, false, nullptr);
    if (e == nullptr)
    {
        // fallback to older API
        Sleep(delay_msec);
        return;
    }
    MMRESULT ret = timeSetEvent(
                    delay_msec,
                    1,
                    (LPTIMECALLBACK)e,
                    0,
                    TIME_ONESHOT | TIME_CALLBACK_EVENT_SET);
    if (ret == 0)
    {
        // fallback to older API
        CloseHandle(e);
        Sleep(delay_msec);
        return;
    }
    WaitForSingleObject(e, INFINITE);
    CloseHandle(e);
}


NamedMutex::NamedMutex(const char* name)
{
    CurrentUserSecurity sec;
    if (!sec.valid())
    {
        return;
    }
    HANDLE h = CreateMutexA(sec.attributes(), FALSE, name);
    if (h != nullptr)
    {
        m_handle.reset(h, closeHandle);
    }
}

bool NamedMutex::try_lock(unsigned long timeout_ms)
{
    if (!m_handle)
    {
        return false;
    }
    DWORD res = WaitForSingleObject(m_handle.get(), timeout_ms);
    // WAIT_ABANDONED grants ownership of the mutex when the previous owner terminated;
    // callers rely only on validated/cached bounds and unlock() must still ReleaseMutex().
    return (res == WAIT_OBJECT_0 || res == WAIT_ABANDONED);
}

void NamedMutex::unlock()
{
    if (!m_handle)
    {
        return;
    }
    BOOL ret = ReleaseMutex(m_handle.get());

    assert( ret != FALSE && "Tried to release a mutex that is not locked" );
    (void)ret;
}

void NamedMutex::closeHandle(void* ptr)
{
    if (ptr)
    {
        #ifndef NDEBUG
        // checks for the error of closing still owned mutex
        BOOL ret1 = ReleaseMutex(ptr);
        assert( ret1 == FALSE && "Tried to delete a mutex that is locked" );
        #endif

        BOOL ret2 = CloseHandle(ptr);

        assert( ret2 != FALSE && "CloseHandle() for a mutex failed" );
        (void)ret2;
    }
}

SharedMemory
SharedMemory::create(const char* name, unsigned long size)
{
    return SharedMemory(name, size);
}

SharedMemory
SharedMemory::open(const char* name, bool writable)
{
    return SharedMemory(name, writable);
}

SharedMemory::SharedMemory(const char* name, unsigned long size)
{
    CurrentUserSecurity sec;
    if (!sec.valid() || size == 0)
    {
        return;
    }
    m_handle.reset(
        CreateFileMappingA(INVALID_HANDLE_VALUE, sec.attributes(), PAGE_READWRITE, 0, size, name),
        closeHandle);
    if (m_handle && GetLastError() != ERROR_ALREADY_EXISTS)
    {
        m_address.reset(
            MapViewOfFile(m_handle.get(), FILE_MAP_WRITE, 0, 0, size),
            unmap);
        if (m_address)
        {
            m_size = size;
            m_writable = true;
            return;
        }
    }
    release();
}

SharedMemory::SharedMemory(const char* name, bool writable)
{
    const DWORD access = writable ? FILE_MAP_WRITE : FILE_MAP_READ;
    m_handle.reset(
        OpenFileMappingA(access, FALSE, name),
        closeHandle);
    if (m_handle)
    {
        m_address.reset(
            MapViewOfFile(m_handle.get(), access, 0, 0, 0),
            unmap);
        if (m_address)
        {
            MEMORY_BASIC_INFORMATION meminfo{};
            if (0 < VirtualQuery(m_address.get(), &meminfo, sizeof(meminfo)))
            {
                m_size = static_cast<unsigned long>(meminfo.RegionSize);
                m_writable = writable;
                return;
            }
        }
    }
    release();
}

void
SharedMemory::release()
{
    m_size = 0;
    m_writable = false;
    m_address.reset();
    m_handle.reset();
}

void
SharedMemory::closeHandle(void* ptr)
{
    if (ptr)
    {
        bool ret = CloseHandle(ptr);

        assert( ret == true && "CloseHandle() for a shared memory failed" );
        (void)ret;
    }
}

void
SharedMemory::unmap(void* ptr)
{
    if (ptr)
    {
        UnmapViewOfFile(ptr);
    }
}

} //namespace softcam
