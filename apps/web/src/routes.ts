import NotFound from "./routes/NotFound.svelte";
import Schedules from "./routes/Schedules.svelte";
import Status from "./routes/Status.svelte";

// Export the route definition object
export default {
	"/": Schedules,
	"/status": Status,
	// Catch-all, must be last
	"*": NotFound,
};
