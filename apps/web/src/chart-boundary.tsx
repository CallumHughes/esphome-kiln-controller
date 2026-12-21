import type { ReactNode } from "react";
import { Component } from "react";

/**
 * Contains an error while drawing a firing's chart, so the readings, Stop,
 * Resume and Discard stay on the page. Without it the router's error page
 * would replace them all. Key it, or a parent, by the firing to try again for
 * the next one.
 */
// biome-ignore lint/style/useReactFunctionComponents: React has no function component that catches render errors
export class ChartBoundary extends Component<
	{ children: ReactNode },
	{ failed: boolean }
> {
	static getDerivedStateFromError() {
		return { failed: true };
	}

	override state: { failed: boolean } = { failed: false };

	override render() {
		return this.state.failed ? (
			<p className="text-muted-foreground text-sm">
				This UI couldn't draw the chart for this firing.
			</p>
		) : (
			this.props.children
		);
	}
}
