const KEY = "pastai.notifications";
/** Lock held by every page that is in front, so that the pages behind it stay silent. */
const IN_FRONT = "pastai.in-front";

/** Browsers offer notifications only on HTTPS and localhost, on iOS only to installed pages. */
export const canNotify = window.isSecureContext && "Notification" in window;

export const notificationsBlocked = (): boolean => canNotify && Notification.permission === "denied";

/** Not a signal: other pages of this browser change it too. */
export const notificationsOn = (): boolean =>
  canNotify && Notification.permission === "granted" && localStorage.getItem(KEY) === "on";

/** Asks for the permission when needed, so it has to run in an event handler. Resolves to `notificationsOn`. */
export async function setNotifications(on: boolean): Promise<boolean> {
  if (!on) localStorage.removeItem(KEY);
  else if ((await Notification.requestPermission()) === "granted") localStorage.setItem(KEY, "on");
  return notificationsOn();
}

const isInFront = (): boolean => document.visibilityState === "visible" && document.hasFocus();

let leaveFront: (() => void) | undefined;

function setInFront(inFront: boolean): void {
  if (!inFront) {
    leaveFront?.();
    leaveFront = undefined;
  } else if (!leaveFront) {
    const left = new Promise<void>(resolve => (leaveFront = resolve));
    void navigator.locks.request(IN_FRONT, { mode: "shared" }, () => left);
  }
}

if (canNotify) {
  const update = () => setInFront(isInFront());
  window.addEventListener("focus", update);
  window.addEventListener("blur", () => setInFront(false));
  document.addEventListener("visibilitychange", update);
  update();
}

export interface PageNotification {
  title: string;
  body: string;
  /** Address to open on click. */
  path: string;
  /** The same event has the same tag in every page of this browser, so it shows up once. */
  tag: string;
  /** Opens the address in this page. */
  open: () => void;
}

/** Shows a notification unless the user is looking at pastai. */
export async function notify({ title, body, path, tag, open }: PageNotification): Promise<void> {
  if (!notificationsOn() || isInFront()) return;
  const { held } = await navigator.locks.query();
  if (held?.some(lock => lock.name === IN_FRONT)) return;
  const options: NotificationOptions = { body, tag, icon: "/icon-192.png", data: path };
  // Android only allows those of a service worker, which the development server does not have.
  const worker = await navigator.serviceWorker.getRegistration();
  if (worker?.active) {
    await worker.showNotification(title, options);
    return;
  }
  const notification = new Notification(title, options);
  notification.addEventListener("click", () => {
    notification.close();
    window.focus();
    open();
  });
}
