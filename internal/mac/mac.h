#pragma once

#include <stddef.h>
#include <stdint.h>

void *tinyPaths(size_t count);
void tinyAddPath(void *list, const void *bytes, size_t length);
void tinyReleasePaths(void *list);

void tinyInstallDockMenu(void);
void tinySetRecent(void *list);
void tinyBadge(long count);
void tinyDroppedPaths(uintptr_t handle);
const char *tinyStartDrag(void *window, void *list, const void *bytes, size_t length, double scale);
