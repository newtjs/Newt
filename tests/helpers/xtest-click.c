#include <X11/Xlib.h>
#include <X11/extensions/XTest.h>
#include <X11/Xatom.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static char *window_name(Display *d, Window w) {
  char *plain = NULL;
  if (XFetchName(d, w, &plain) && plain) return plain;
  Atom net_name = XInternAtom(d, "_NET_WM_NAME", True);
  Atom utf8 = XInternAtom(d, "UTF8_STRING", True);
  if (net_name && utf8) {
    unsigned char *data = NULL; Atom type = None; int format = 0;
    unsigned long nitems = 0, after = 0;
    if (XGetWindowProperty(d, w, net_name, 0, 256, False, utf8,
                           &type, &format, &nitems, &after, &data) == Success &&
        data && nitems) {
      char *result = malloc(nitems + 1);
      memcpy(result, data, nitems);
      result[nitems] = 0;
      XFree(data);
      return result;
    }
  }
  return NULL;
}

static int find_window(Display *d, Window w, const char *needle, Window *out, int *ox, int *oy) {
  char *name = window_name(d, w);
  if (name) {
    if (strstr(name, needle)) {
      Window root, parent, *children = NULL; unsigned int n = 0; Window child;
      XQueryTree(d, w, &root, &parent, &children, &n);
      if (children) XFree(children);
      XTranslateCoordinates(d, w, root, 0, 0, ox, oy, &child);
      *out = w; free(name); return 1;
    }
    free(name);
  }
  Window root, parent, *children = NULL; unsigned int n = 0;
  if (XQueryTree(d, w, &root, &parent, &children, &n) && children) {
    for (unsigned int i = 0; i < n; i++) {
      if (find_window(d, children[i], needle, out, ox, oy)) { XFree(children); return 1; }
    }
    XFree(children);
  }
  return 0;
}

static Window get_active_window(Display *d, Window root) {
  Atom prop = XInternAtom(d, "_NET_ACTIVE_WINDOW", True);
  if (!prop) return None;
  Atom type = None; int format = 0;
  unsigned long nitems = 0, after = 0;
  Window *data = NULL;
  Window result = None;
  if (XGetWindowProperty(d, root, prop, 0, 1, False, XA_WINDOW,
                         &type, &format, &nitems, &after,
                         (unsigned char **)&data) == Success &&
      data && nitems) {
    result = data[0];
    XFree(data);
  }
  return result;
}

static unsigned long get_current_desktop(Display *d, Window root) {
  Atom prop = XInternAtom(d, "_NET_CURRENT_DESKTOP", True);
  if (!prop) return 0;
  Atom type = None; int format = 0;
  unsigned long nitems = 0, after = 0, *data = NULL;
  unsigned long result = 0;
  if (XGetWindowProperty(d, root, prop, 0, 1, False, XA_CARDINAL,
                         &type, &format, &nitems, &after,
                         (unsigned char **)&data) == Success &&
      data && nitems) {
    result = data[0];
    XFree(data);
  }
  return result;
}

static void move_to_current_desktop(Display *d, Window root, Window target) {
  Atom msg = XInternAtom(d, "_NET_WM_DESKTOP", False);
  if (msg == None) return;
  XEvent ev;
  XClientMessageEvent* cme = &ev.xclient;
  cme->type = ClientMessage;
  cme->serial = 0;
  cme->send_event = True;
  cme->window = target;
  cme->message_type = msg;
  cme->format = 32;
  cme->data.l[0] = (long)get_current_desktop(d, root);
  cme->data.l[1] = 1;
  cme->data.l[2] = CurrentTime;
  cme->data.l[3] = 0;
  cme->data.l[4] = 0;
  XSendEvent(d, root, False,
             SubstructureRedirectMask | SubstructureNotifyMask, &ev);
  XFlush(d);
}

static long get_window_desktop(Display *d, Window w) {
  Atom prop = XInternAtom(d, "_NET_WM_DESKTOP", True);
  if (!prop) return -1;
  Atom type = None; int format = 0;
  unsigned long nitems = 0, after = 0, *data = NULL;
  long result = -1;
  if (XGetWindowProperty(d, w, prop, 0, 1, False, XA_CARDINAL,
                         &type, &format, &nitems, &after,
                         (unsigned char **)&data) == Success &&
      data && nitems) {
    result = (long)data[0];
    XFree(data);
  }
  return result;
}

static void switch_to_desktop(Display *d, Window root, unsigned long desktop) {
  Atom msg = XInternAtom(d, "_NET_CURRENT_DESKTOP", False);
  if (msg == None) return;
  XEvent ev;
  XClientMessageEvent* cme = &ev.xclient;
  cme->type = ClientMessage;
  cme->serial = 0;
  cme->send_event = True;
  cme->window = root;
  cme->message_type = msg;
  cme->format = 32;
  cme->data.l[0] = (long)desktop;
  cme->data.l[1] = CurrentTime;
  cme->data.l[2] = 1;
  cme->data.l[3] = 0;
  cme->data.l[4] = 0;
  XSendEvent(d, root, False,
             SubstructureRedirectMask | SubstructureNotifyMask, &ev);
  XFlush(d);
}

static void request_activation(Display *d, Window root, Window target) {


  move_to_current_desktop(d, root, target);
  XRaiseWindow(d, target);
  XSetInputFocus(d, target, RevertToPointerRoot, CurrentTime);
  Atom wmMsg = XInternAtom(d, "_NET_WM_WINDOW_OPCODE", False);
  if (wmMsg != None) {
    XEvent ev;
    XClientMessageEvent* cme = &ev.xclient;
    cme->type = ClientMessage;
    cme->serial = 0;
    cme->send_event = True;
    cme->window = target;
    cme->message_type = wmMsg;
    cme->format = 32;
    cme->data.l[0] = 1;
    cme->data.l[1] = CurrentTime;
    cme->data.l[2] = 0;
    cme->data.l[3] = 0;
    cme->data.l[4] = 0;
    XSendEvent(d, root, False,
               SubstructureRedirectMask | SubstructureNotifyMask, &ev);
  }
  XFlush(d);
}

static int x_error_handler(Display *d, XErrorEvent *e) {
  (void)d; (void)e;
  return 0;
}

int main(int argc, char **argv) {
  const char *needle = argc > 1 ? argv[1] : "Newt";
  int dx = argc > 2 ? atoi(argv[2]) : 500;
  int dy = argc > 3 ? atoi(argv[3]) : 400;
  int button = argc > 4 ? atoi(argv[4]) : 3;
  Display *d = XOpenDisplay(NULL);
  if (!d) { fprintf(stderr, "no display\n"); return 1; }
  XSetErrorHandler(x_error_handler);
  Window root = DefaultRootWindow(d);
  Window target = None; int wx = 0, wy = 0;
  if (!find_window(d, root, needle, &target, &wx, &wy)) {
    fprintf(stderr, "window not found: %s\n", needle); return 2;
  }







  int activated = 0;
  for (int attempt = 0; attempt < 20; attempt++) {
    if (attempt % 5 == 0) request_activation(d, root, target);
    usleep(100000);
    if (get_active_window(d, root) == target) { activated = 1; break; }
  }

  {
    Window child = None;
    XTranslateCoordinates(d, target, root, 0, 0, &wx, &wy, &child);
  }
  int px = wx + dx, py = wy + dy;
  XWarpPointer(d, None, root, 0, 0, 0, 0, px, py);
  XFlush(d);
  usleep(30000);





  int topmost = 0;
  {
    char topName[128] = "?";
    Window wr = None;
    for (int attempt = 0; attempt < 15 && !topmost; attempt++) {
      Window rr = None;
      int rx = 0, ry = 0, wx2 = 0, wy2 = 0;
      unsigned int mask = 0;
      wr = None;
      if (XQueryPointer(d, root, &rr, &wr, &rx, &ry, &wx2, &wy2, &mask) && wr) {
        Window cur = wr;
        for (int depth = 0; depth < 32 && cur && cur != root; depth++) {
          if (cur == target) topmost = 1;
          Window r2, p2, *ch = NULL; unsigned int n2 = 0;
          if (!XQueryTree(d, cur, &r2, &p2, &ch, &n2)) break;
          if (ch) XFree(ch);
          cur = p2;
        }
        char *nm = window_name(d, wr);
        if (nm) { snprintf(topName, sizeof(topName), "%s", nm); free(nm); }
      }
      if (!topmost) {
        long wdesk = get_window_desktop(d, target);
        unsigned long curdesk = get_current_desktop(d, root);
        if (wdesk >= 0 && (unsigned long)wdesk != curdesk) {
          switch_to_desktop(d, root, (unsigned long)wdesk);
          usleep(150000);
        }
        request_activation(d, root, target);
        XWarpPointer(d, None, root, 0, 0, 0, 0, px, py);
        XFlush(d);
        usleep(100000);
      }
    }
    printf("topmost=%d atpoint=%lu '%s' desk=%ld cur=%lu\n", topmost,
           (unsigned long)wr, topName, get_window_desktop(d, target),
           get_current_desktop(d, root));
    XFlush(d);
  }
  XTestFakeButtonEvent(d, button, True, CurrentTime);
  XSync(d, False);
  usleep(80000);
  XTestFakeButtonEvent(d, button, False, CurrentTime);
  XSync(d, False);
  usleep(80000);
  printf("window=%lu at=%d,%d clicked=%d,%d button=%d active=%d\n",
         (unsigned long)target, wx, wy, px, py, button, activated);
  return 0;
}
