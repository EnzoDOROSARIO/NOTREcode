#include <fcntl.h>
#include <sys/syscall.h>
#include <unistd.h>
int main(void) {
  int fd = syscall(SYS_openat, AT_FDCWD, "native-input", O_RDONLY, 0);
  char value;
  return fd < 0 || read(fd, &value, 1) != 1 || value != 'x';
}
