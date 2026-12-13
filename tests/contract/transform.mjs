import { stripTypeScriptTypes } from "node:module";

export default {
	process: (source, filename) =>
		({
			code: stripTypeScriptTypes(source, { mode: "strip", sourceUrl: filename })
		})
};
