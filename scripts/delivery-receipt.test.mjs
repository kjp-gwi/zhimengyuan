import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { reviewDelivery } from "../lib/delivery.mjs";
import { createGarden } from "../public/js/garden.js";

const pending = () => ({
  id: "a/b", delivery: { id: "item", status: "pending", goalId: "g" },
  turns: [{ delivery: { id: "item", status: "pending" } }],
  goal: { id: "g", status: "pending_review" },
});
function receipt(action) {
  const thread = pending();
  reviewDelivery(thread, { id: "item", action });
  return thread;
}

for (const action of ["confirm", "reject"]) {
  test(action + " replays the exact human decision without rewriting any dates or goal state", () => {
    const thread = receipt(action);
    const old = structuredClone(thread);
    const input = { id: "item", action };
    assert.deepEqual(reviewDelivery(thread, input, new Date("2040-01-01")), { ok: true, replayed: true });
    assert.equal(reviewDelivery(thread, { ...input, id: "old" }).status, 409);
    assert.equal(reviewDelivery(thread, { ...input, action: action === "confirm" ? "reject" : "confirm" }).status, 409);
    assert.deepEqual(thread, old);
    for (const patch of [{ reviewedAt: "bad" }, { reviewedBy: "machine" }, { releaseAuthorized: true }, { independentlyVerified: null }]) {
      const invalid = structuredClone(old);
      Object.assign(invalid.delivery, patch);
      assert.equal(reviewDelivery(invalid, input).status, 409);
    }
  });
}

function fixture(t, api, confirm = async () => true) {
  const dom = new JSDOM("<body></body>");
  const prev = globalThis.document;
  globalThis.document = dom.window.document;
  t.after(() => { dom.window.close(); globalThis.document = prev; });
  const done = Promise.withResolvers();
  const state = { thread: pending(), requests: [] };
  const garden = createGarden({
    confirm, getThread: () => state.thread, formatDateTime: String,
    api: async (url, opts = {}) => {
      state.requests.push([opts.method || "GET", url]);
      return api(state, opts.method || "GET");
    },
    applyThread: thread => { if (thread) state.thread = thread; },
    showToast: done.resolve,
  });
  state.click = async action => {
    const card = garden.renderDeliveryCard(state.thread);
    card.querySelector('[data-garden-act="delivery-' + action + '"]').click();
    return done.promise;
  };
  return state;
}

for (const action of ["confirm", "reject"]) {
  test(action + " lost response reads back once and never resends", {timeout:3000}, async t => {
    const ui = fixture(t, (_, method) => {
      if (method === "POST") throw new TypeError("offline");
      return { thread: receipt(action) };
    });
    const message = await ui.click(action);
    assert.match(message, action === "confirm" ? /未验收、未发布/ : /已退回/);
    assert.equal(ui.thread.delivery.reviewedBy, "user");
    assert.deepEqual(ui.requests, [["POST", "/api/threads/a%2Fb/delivery"], ["GET", "/api/threads/a%2Fb"]]);
  });
}

for (const kind of ["offline", "otherThread", "otherDelivery", "opposite", "machine", "noTimestamp", "release", "independent", "replaced"]) {
  test("no false confirmation for " + kind, {timeout:3000}, async t => {
    const ui = fixture(t, (state, method) => {
      if (kind === "offline") throw new TypeError("offline");
      const thread = receipt(kind === "opposite" ? "reject" : "confirm");
      if (kind === "otherThread") thread.id = "other";
      if (kind === "otherDelivery") thread.delivery.id = "other";
      if (kind === "machine") thread.delivery.reviewedBy = "machine";
      if (kind === "noTimestamp") delete thread.delivery.reviewedAt;
      if (kind === "release") thread.delivery.releaseAuthorized = true;
      if (kind === "independent") thread.delivery.independentlyVerified = true;
      if (kind === "replaced") {
        if (method === "POST") throw new Error("timeout");
        state.thread = pending();
        state.thread.delivery.id = "new";
      }
      return { thread };
    });
    const message = await ui.click("confirm");
    assert.doesNotMatch(message, /已确认收件|已退回/);
    assert.equal(ui.thread.delivery.id, kind === "replaced" ? "new" : "item");
    assert.notEqual(ui.thread.delivery.status, "confirmed");
    assert.equal(ui.requests.filter(([method]) => method === "POST").length, 1);
    assert.ok(ui.requests.length <= 2);
  });
}

test("a new delivery during the confirmation dialog cancels the old action", {timeout:3000}, async t => {
  const ui = fixture(t, () => ({}), async () => {
    ui.thread = pending();
    ui.thread.delivery.id = "new";
    return true;
  });
  assert.match(await ui.click("confirm"), /更新/);
  assert.deepEqual(ui.requests, []);
});

test("a conflict refreshes the opposite decision without claiming success", {timeout:3000}, async t => {
  const ui = fixture(t, (_, method) => {
    if (method === "POST") throw Object.assign(new Error("conflict"), {status:409});
    return { thread: receipt("reject") };
  });
  assert.match(await ui.click("confirm"), /更新/);
  assert.equal(ui.thread.delivery.status, "rejected");
  assert.equal(ui.requests.length, 2);
});

test("an earlier server event wins over a late reply and preserves newer data", {timeout:3000}, async t => {
  const ui = fixture(t, state => {
    state.thread = { ...receipt("confirm"), title: "new title" };
    throw new TypeError("offline");
  });
  assert.match(await ui.click("confirm"), /未验收、未发布/);
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.thread.title, "new title");
});
