import { mount } from "svelte";
import App from "./kiln-app.svelte";

const target = document.querySelector("esp-app");
if (!target) {
	throw new Error("Cannot mount the kiln UI without an <esp-app> element");
}

const app = mount(App, { target });

export default app;
