import { render } from "@solidjs/web";
import { App } from "./app";
import "./styles.css";

// iOS applies :active, which shows that a button is pressed, only on pages that listen to touches.
document.addEventListener("touchstart", () => {}, { passive: true });

render(() => <App />, document.getElementById("app")!);
