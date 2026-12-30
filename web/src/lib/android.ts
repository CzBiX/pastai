/** Whether this page is the one inside the Android app: `vite build --mode android` builds it. */
export const inApp = import.meta.env.MODE === "android";
