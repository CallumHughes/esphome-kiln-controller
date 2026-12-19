import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router";
import { App } from "./app";
import { ensureViewport } from "./lib/viewport";
import "./index.css";

ensureViewport();
const target = document.querySelector("esp-app");
if (!target) {
	throw new Error("Cannot mount the kiln UI without an <esp-app> element");
}
const client = new QueryClient();
createRoot(target).render(
	<StrictMode>
		<QueryClientProvider client={client}>
			<HashRouter>
				<App />
			</HashRouter>
		</QueryClientProvider>
	</StrictMode>
);
