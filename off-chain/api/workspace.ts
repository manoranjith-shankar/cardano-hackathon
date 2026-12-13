import type { IncomingMessage, ServerResponse } from "node:http";
import { handleWorkspace } from "../src/web.js";

export default function workspace(request: IncomingMessage, response: ServerResponse) {
  return handleWorkspace(request, response, true);
}
