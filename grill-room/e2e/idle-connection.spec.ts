import http from "node:http";

import { expect, test } from "@playwright/test";

type Answer = {
  status: number | undefined;
  keepAlive: string | string[] | undefined;
  reusedSocket: boolean;
};

function listProjects(url: URL, agent: http.Agent): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { agent }, (response) => {
      response.on("error", reject);
      // The socket goes back to the agent only once the answer is read.
      response.on("end", () =>
        resolve({
          status: response.statusCode,
          keepAlive: response.headers["keep-alive"],
          reusedSocket: request.reusedSocket,
        }),
      );
      response.resume();
    });
    request.on("error", reject);
  });
}

test("the dev server keeps an idle connection open", async ({ baseURL }) => {
  const url = new URL("/_agent-native/actions/list-projects", baseURL);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const first = await listProjects(url, agent);
    // Longer than Node's default 5 s limit plus its 1 s margin.
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    const second = await listProjects(url, agent);

    expect(first).toMatchObject({ status: 200 });
    expect(second).toMatchObject({ status: 200, reusedSocket: true });
    // Node announces every idle limit except 0 in a Keep-Alive header.
    expect(first.keepAlive).toBeUndefined();
    expect(second.keepAlive).toBeUndefined();
  } finally {
    agent.destroy();
  }
});
