#define _GNU_SOURCE
#include <stdio.h>
#include <fcntl.h>
#include <dirent.h>
#include <sys/stat.h>
#include <stdarg.h>
#include <unistd.h>
#include <dlfcn.h>
#ifdef __APPLE__
#define HOOK(n) static struct {void *a,*b;} pair_##n __attribute__((used,section("__DATA,__interpose")))={(void*)my_##n,(void*)n};
#define NAME(n) my_##n
#define REAL(n) n
#else
#define HOOK(n)
#define NAME(n) n
#define REAL(n) ((__typeof__(&n))dlsym(RTLD_NEXT,#n))
#endif
#define LOG(x) dprintf(2,"@%d %s %s\n",getpid(),__func__,x)
#define OPEN(n) int NAME(n)(const char*p,int f,...){int m=0;if(f&O_CREAT){va_list v;va_start(v,f);m=va_arg(v,int);va_end(v);}LOG(p);return REAL(n)(p,f,m);} HOOK(n)
OPEN(open)
#ifndef __APPLE__
OPEN(open64)
#endif
int NAME(stat)(const char*p,struct stat*s){LOG(p);return REAL(stat)(p,s);}
HOOK(stat)
DIR* NAME(opendir)(const char*p){LOG(p);return REAL(opendir)(p);}
HOOK(opendir)
struct dirent* NAME(readdir)(DIR*d){LOG("entry");return REAL(readdir)(d);}
HOOK(readdir)

