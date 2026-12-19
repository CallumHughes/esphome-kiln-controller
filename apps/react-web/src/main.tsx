import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createHashRouter, RouterProvider } from "react-router";
import { routes } from "./app";
import { ensureViewport } from "./lib/viewport";
import "./index.css";

ensureViewport();
const target = document.querySelector("esp-app");
if (!target) {
	throw new Error("Cannot mount the kiln UI without an <esp-app> element");
}
const client = new QueryClient();
const router = createHashRouter(routes);
createRoot(target).render(
	<StrictMode>
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	</StrictMode>
);
