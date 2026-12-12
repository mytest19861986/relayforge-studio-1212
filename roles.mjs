import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const origin = "http://127.0.0.1:18472";
function client() {
  let cookie = "";
  return async (op, args = {}, expected = 200) => {
    const response = await fetch(origin + "/api", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ op, ...args }),
    });
    assert.equal(response.status, expected, op);
    if (response.headers.has("set-cookie"))
      cookie = response.headers.get("set-cookie").split(";")[0];
    return response.json();
  };
}
const admin = client(),
  user = client(),
  login = "qa" + randomUUID().slice(0, 8),
  password = randomUUID();
await admin("login", { login: "admin", password: "demo" });
const a = await admin("state");
assert(a.demo && a.me.admin);
await admin("create", { login, password, label: "کاربر آزمایشی" });
await user("login", { login, password });
const b = await user("state");
assert(
  !b.me.admin && !b.users.length && b.audit.every((x) => x.actor === login),
);
for (const op of ["toggle", "create", "resetPassword"])
  await user(op, { login: "user", password, label: "test" }, 400);
assert(!JSON.stringify(a.users).includes("hash"));
const d = await admin("preview", {
  ...a.posts[0],
  content: "private",
  targets: ["Bale:2"],
});
await user("publish", { id: d.id, confirm: true, approved: true }, 400);
await admin("toggle", { login });
await user("state", {}, 400);
await user("login", { login, password }, 400);
await admin("toggle", { login });
await user("login", { login, password });
const next = randomUUID();
await admin("resetPassword", { login, password: next });
await user("state", {}, 400);
await user("login", { login, password }, 400);
await user("login", { login, password: next });
await admin("toggle", { login });
console.log(
  "PASS roles, isolation, suspension, session revocation, password reset",
);
