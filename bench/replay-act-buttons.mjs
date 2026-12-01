import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

const [executable, fixtureDirectory] = process.argv.slice(2);
if (!executable || !fixtureDirectory) throw new Error("Usage: node bench/replay-act-buttons.mjs BROWSER FIXTURE_DIRECTORY");
const receipt = JSON.parse(await readFile(new URL("./receipts/act-button-names.json", import.meta.url), "utf8"));
const profile = await mkdtemp(join(tmpdir(), "minions-act-browser-"));
const browser = spawn(executable, ["--headless", "--disable-extensions", "--disable-background-networking",
  "--remote-debugging-pipe", "--user-data-dir=" + profile, "about:blank"], {
  stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true,
});
const closed = new Promise(resolve => browser.once("close", resolve));
let sequence = 0;
const pending = new Map();
let buffer = "";
browser.stdio[4].setEncoding("utf8");
browser.stdio[4].on("data", chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\0")) >= 0) {
    const msg = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    pending.get(msg.id)?.(msg);
  }
});
function call(method, params = {}, sessionId) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error("Browser timed out on " + method));
    }, 10000);
    pending.set(id, msg => {
      clearTimeout(timeout);
      pending.delete(id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}

try {
  await once(browser, "spawn");
  console.log((await call("Browser.getVersion")).product);
  const { targetId } = await call("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  const tab = (method, params) => call(method, params, sessionId);
  await tab("Accessibility.enable");
  const { frameTree } = await tab("Page.getFrameTree");
  let correct = 0;
  for (const { id, expected } of receipt.cases) {
    const html = await readFile(join(fixtureDirectory, id + ".html"), "utf8");
    await tab("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
    const { nodes } = await tab("Accessibility.getFullAXTree");
    const buttons = [];
    for (const node of nodes) {
      if (node.ignored || node.role?.value !== "button") continue;
      const { node: dom } = await tab("DOM.describeNode", { backendNodeId: node.backendDOMNodeId });
      const attrs = dom.attributes ?? [];
      const imageInput = dom.localName === "input" && attrs.some((key, i) =>
        i % 2 === 0 && key === "type" && attrs[i + 1].toLowerCase() === "image");
      if (!imageInput) buttons.push(node.name?.value?.trim() ?? "");
    }
    const outcome = buttons.length === 0 ? "inapplicable" : buttons.every(Boolean) ? "passed" : "failed";
    if (outcome === expected) correct++;
    else console.log(id, "expected", expected, "got", outcome);
  }
  console.log(correct + "/" + receipt.cases.length + " matched");
  if (correct !== receipt.cases.length) process.exitCode = 1;
} finally {
  browser.kill();
  await closed;
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
