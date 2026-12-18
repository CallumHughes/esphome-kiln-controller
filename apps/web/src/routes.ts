import Status from "./routes/kiln-status.svelte";
import NotFound from "./routes/not-found.svelte";
import Schedules from "./routes/schedule-editor.svelte";

// Export the route definition object
export default {
	"/": Schedules,
	"/status": Status,
	// Catch-all, must be last
	"*": NotFound,
};
