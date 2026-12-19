/**
 * ESPHome's web_server page (build_index_html) has no viewport meta tag, so
 * mobile browsers lay it out at ~980px. Add one before rendering if the host
 * page didn't supply its own.
 */
export function ensureViewport(doc: Document = document) {
	if (doc.querySelector('meta[name="viewport"]')) {
		return;
	}
	const meta = doc.createElement("meta");
	meta.name = "viewport";
	meta.content = "width=device-width, initial-scale=1";
	doc.head.append(meta);
}
