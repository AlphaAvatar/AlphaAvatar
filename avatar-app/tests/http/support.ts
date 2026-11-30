/** Local HTTP servers for tests that need real HTTP exchanges but no Host. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

export interface Received {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

export interface Running {
  readonly url: string;
  /** Every request the server got, with its headers and body. */
  readonly received: Received[];
  close(): Promise<void>;
}

/** A server on a free loopback port that records each request, then lets `answer` reply. */
export async function serve(
  answer: (request: Received, response: ServerResponse) => void,
): Promise<Running> {
  const received: Received[] = [];
  const connections = new Set<Socket>();
  const server: Server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      const got = {
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body,
      };
      received.push(got);
      answer(got, response);
    });
  });
  server.on("connection", (connection) => {
    connections.add(connection);
    connection.on("close", () => connections.delete(connection));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    received,
    async close() {
      // A canceled request may leave its connection open; closing waits for none.
      connections.forEach((connection) => connection.destroy());
      await new Promise((done) => server.close(done));
    },
  };
}
