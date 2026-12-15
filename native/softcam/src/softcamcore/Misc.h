#pragma once

#include <memory>
#include <cstdint>


namespace softcam {


/// Time Measurement and Sleep
class Timer
{
 public:
    Timer();

    float   get();
    void    rewind(float delta);
    void    reset();

    static void     sleep(float seconds);

 private:
    std::uint64_t   m_clock;
    std::uint64_t   m_frequency;
};


/// Inter-process Mutex
class NamedMutex
{
 public:
    static constexpr unsigned long DEFAULT_TIMEOUT_MS = 200;

    explicit NamedMutex(const char* name);

    bool        try_lock(unsigned long timeout_ms = DEFAULT_TIMEOUT_MS);
    void        unlock();

    class ScopedLock
    {
     public:
        explicit ScopedLock(NamedMutex& mutex, unsigned long timeout_ms = DEFAULT_TIMEOUT_MS)
            : m_mutex(mutex), m_locked(mutex.try_lock(timeout_ms)) {}
        ~ScopedLock()
        {
            if (m_locked)
            {
                m_mutex.unlock();
            }
        }
        ScopedLock(const ScopedLock&) = delete;
        ScopedLock& operator=(const ScopedLock&) = delete;

        explicit operator bool() const { return m_locked; }

     private:
        NamedMutex& m_mutex;
        bool        m_locked;
    };

 private:
    std::shared_ptr<void>   m_handle;

    static void closeHandle(void*);
};


/// Inter-process Shared Memory
class SharedMemory
{
 public:
    SharedMemory() {}
    static SharedMemory create(const char* name, unsigned long size);
    static SharedMemory open(const char* name, bool writable = false);

    explicit operator bool() const { return m_address.get() != nullptr; }

    unsigned long   size() const { return m_size; }
    bool            writable() const { return m_writable; }
    void*           get() { return m_writable ? m_address.get() : nullptr; }
    const void*     get() const { return m_address.get(); }
    const void*     cget() const { return m_address.get(); }

 private:
    std::shared_ptr<void>   m_handle;
    std::shared_ptr<void>   m_address;
    unsigned long           m_size = 0;
    bool                    m_writable = false;

    explicit SharedMemory(const char* name, unsigned long size);
    explicit SharedMemory(const char* name, bool writable);
    void    release();

    static void closeHandle(void*);
    static void unmap(void* ptr);
};


} //namespace softcam
