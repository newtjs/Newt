#include <X11/Xlib.h>
#include <X11/extensions/XTest.h>
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
  if (argc < 5) { fprintf(stderr, "usage: xtest-drag x1 y1 x2 y2 [button]\n"); return 1; }
  int x1 = atoi(argv[1]), y1 = atoi(argv[2]), x2 = atoi(argv[3]), y2 = atoi(argv[4]);
  int button = argc > 5 ? atoi(argv[5]) : 1;
  Display *d = XOpenDisplay(NULL);
  if (!d) { fprintf(stderr, "no display\n"); return 1; }
  XTestFakeMotionEvent(d, 0, x1, y1, CurrentTime);
  XFlush(d);
  XTestFakeButtonEvent(d, button, True, CurrentTime);
  XFlush(d);
  int steps = 20;
  for (int i = 1; i <= steps; i++) {
    int x = x1 + (x2 - x1) * i / steps;
    int y = y1 + (y2 - y1) * i / steps;
    XTestFakeMotionEvent(d, 0, x, y, CurrentTime);
    XFlush(d);
  }
  XTestFakeButtonEvent(d, button, False, CurrentTime);
  XFlush(d);
  printf("drag %d,%d -> %d,%d\n", x1, y1, x2, y2);
  return 0;
}
