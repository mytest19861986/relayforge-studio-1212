const $ = (id) => document.getElementById(id);
let data, post, draft, page, timer;
const demo = location.port === "18472";
const esc = (x) =>
  String(x)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const name = (id) =>
  esc(data.channels.find((c) => c.id === id)?.name || id) +
  " <span>" +
  esc(id) +
  "</span>";
const date = (t) => new Date(t).toLocaleString("fa-IR");
const statuses = {
  sent: "منتشر شد",
  simulated: "شبیه‌سازی شد",
  active: "در جریان",
  pending: "در صف",
  sending: "در حال ارسال",
  failed: "ناموفق",
  unknown: "نامشخص",
  partial: "ارسال ناقص",
  cancelled: "لغو شد",
};
$("banner").hidden = !demo;
$("hint").textContent = demo
  ? "ورود تمرینی با admin یا user و رمز demo"
  : "برای دریافت حساب با مدیر سامانه تماس بگیرید.";
$("tz").textContent =
  "پیش‌فرض انتشار فوری است • " +
  Intl.DateTimeFormat().resolvedOptions().timeZone;
function notify(msg) {
  if ($("modal").open) {
    $("warning").textContent = msg;
    return;
  }
  $("notice").textContent = msg;
  $("notice").hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($("notice").hidden = true), 5500);
}
async function api(op, body = {}) {
  let result = await (
    await fetch("/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, op, actor: data?.me.login }),
    })
  ).json();
  if (result.error === "وارد شوید" && data) location.reload();
  if (result.error) throw Error(result.error);
  return result;
}
function bind(id, fn, event = "click") {
  $(id).addEventListener(event, async (e) => {
    e.preventDefault();
    const button =
      e.target.closest("button") || e.target.querySelector("button");
    const old = button?.textContent;
    if (button) {
      button.disabled = true;
      button.textContent = "در حال انجام…";
    }
    try {
      await fn(e);
    } catch (err) {
      notify(err.message);
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = old;
      }
    }
  });
}
function navigate(id) {
  page = id;
  panel(id);

  for (const btn of document.querySelectorAll("[data-page]")) {
    $(btn.dataset.page).hidden = btn.dataset.page !== page;
    btn.classList.toggle("selected", btn.dataset.page === page);
    btn.onclick = () => navigate(btn.dataset.page);
  }
  if (["home", "calendar", "history", "activity", "team"].includes(id))
    refresh()
      .then(() => {
        if (page === id) panel(id);
      })
      .catch((e) => notify(e.message));
}
async function refresh() {
  const next = await api("state");
  if (data && next.me.login !== data.me.login) {
    location.reload();
    throw Error("حساب تغییر کرد");
  }
  data = next;
  renderHistory();
}
function renderHistory() {
  const groups = Object.groupBy(filtered(), (j) => j.batch);
  $("jobs").innerHTML =
    Object.entries(groups)
      .map(
        ([id, rows]) =>
          '<article class="card"><h2>' +
          (rows.every((j) => j.state === rows[0].state)
            ? statuses[rows[0].state]
            : statuses[data.summary[id]]) +
          " · " +
          rows.filter((j) => j.state === "sent").length +
          " از " +
          rows.length +
          " منتشر شده</h2><p>" +
          esc(rows[0].content) +
          "</p>" +
          rows
            .map(
              (j) =>
                '<div class="item">' +
                name(j.dest) +
                statuses[j.state] +
                " • " +
                date(j.due) +
                " " +
                esc(j.detail || "") +
                (j.state === "failed"
                  ? ' <button data-op="retry" data-id="' +
                    j.id +
                    '">تلاش مجدد</button>'
                  : j.state === "pending"
                    ? ' <button data-op="cancel" data-id="' +
                      j.id +
                      '">لغو</button>'
                    : "") +
                data.attempts
                  .filter((a) => a.job === j.id)
                  .map(
                    (a) =>
                      "<p>" +
                      date(a.started) +
                      " • " +
                      statuses[a.state] +
                      " " +
                      esc(a.detail || "") +
                      "</p>",
                  )
                  .join("") +
                "</div>",
            )
            .join("") +
          "</article>",
      )
      .join("") || '<article class="card">هنوز انتشاری ثبت نشده است.</article>';
}
async function init() {
  await refresh();
  $("login").hidden = true;
  document.querySelector("nav").hidden = false;
  $("exit").hidden = false;
  $("connect").hidden = demo;
  $("list").innerHTML =
    data.channels
      .map((c) => '<div class="item">' + name(c.id) + esc(c.health) + "</div>")
      .join("") || "برای شروع یک مبدأ و حداقل یک مقصد ثبت کنید.";
  $("source").innerHTML = data.channels
    .filter((c) => c.mode !== "write")
    .map(
      (c) =>
        '<option value="' +
        esc(c.id) +
        '">' +
        esc(c.name) +
        " • " +
        c.platform +
        "</option>",
    )
    .join("");
  selectSource();
  document.body.classList.remove("guest");
  sidebar();
  navigate("home");
}
function selectSource() {
  post = null;
  $("content").value = "";
  $("content").disabled = true;
  const id = $("source").value;
  $("posts").innerHTML =
    data.posts
      .filter((p) => p.source === id)
      .map(
        (p) =>
          '<button class="item" data-mid="' +
          esc(p.mid) +
          '">' +
          esc(p.original) +
          "<span>" +
          date(p.stamp) +
          "</span></button>",
      )
      .join("") || "پیامی موجود نیست.";
  $("targets").innerHTML =
    data.channels
      .filter((c) => c.mode !== "read" && c.id !== id)
      .map(
        (c) =>
          '<label class="item"><input type="checkbox" value="' +
          esc(c.id) +
          '"> ' +
          name(c.id) +
          esc(c.health) +
          "</label>",
      )
      .join("") || "از بخش کانال‌ها مقصد اضافه کنید.";
}
$("posts").onclick = (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  post = data.posts.find(
    (p) => p.source === $("source").value && p.mid === btn.dataset.mid,
  );
  for (const el of $("posts").children)
    el.classList.toggle("selected", btn === el);
  $("content").disabled = false;
  $("content").value = post.original;
};
$("source").onchange = selectSource;
$("later").onchange = () => ($("due").hidden = !$("later").checked);
bind(
  "login",
  async () => {
    await api("login", Object.fromEntries(new FormData($("login"))));
    $("login").reset();
    await init();
  },
  "submit",
);
bind("exit", async () => {
  await api("logout");
  location.reload();
});
bind(
  "connect",
  async () => {
    const r = await api(
      "connect",
      Object.fromEntries(new FormData($("connect"))),
    );
    $("connect").reset();
    await init();
    navigate("channels");
    notify(r.health);
  },
  "submit",
);
bind("pull", async () => {
  let r = await api("pull", { source: $("source").value });
  await refresh();
  selectSource();
  notify(r.count + " پیام • " + (r.skipped || 0) + " مورد پشتیبانی‌نشده");
});
bind("reset", () => {
  if (post) $("content").value = post.original;
});
bind("ai", async () => {
  if (!post) throw Error("پیام انتخاب کنید");
  const current = post,
    old = $("content").value;
  const r = await api("ai", post);
  if (current === post && old === $("content").value)
    $("content").value = r.text;
});
bind("preview", async () => {
  if (!post) throw Error("پیام انتخاب کنید");
  const due = $("later").checked ? Date.parse($("due").value) : 0;
  if ($("later").checked && !due) throw Error("زمان را مشخص کنید");
  draft = await api("preview", {
    ...post,
    content: $("content").value,
    due,
    targets: [...document.querySelectorAll("#targets input:checked")].map(
      (e) => e.value,
    ),
  });
  $("review").innerHTML =
    "مبدأ • " +
    name(draft.source) +
    "<p>" +
    (due ? date(due) : "فوری") +
    "</p>" +
    (draft.ai
      ? '<p>متن اصلی • بازنویسی هنوز تأیید نشده است</p><div class="item">' +
        esc(draft.original) +
        "</div>"
      : "") +
    draft.targets
      .map(
        (t) => '<div class="item">' + name(t) + esc(draft.content) + "</div>",
      )
      .join("");
  $("approval").hidden = !draft.ai;
  $("approve").checked = false;
  $("publish").disabled = !!draft.ai;
  $("publish").textContent = demo
    ? "شبیه‌سازی"
    : due
      ? "تأیید و زمان‌بندی"
      : "تأیید و انتشار";
  $("warning").textContent = "";
  $("modal").showModal();
});
$("approve").onchange = () => ($("publish").disabled = !$("approve").checked);
$("back").onclick = () => $("modal").close();
bind("publish", async () => {
  await api("publish", {
    id: draft.id,
    confirm: true,
    approved: $("approve").checked,
  });
  $("modal").close();
  navigate("history");
  notify("تکراری‌ها دوباره ارسال نمی‌شوند.");
});
$("jobs").onclick = async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  try {
    await api(b.dataset.op, { id: Number(b.dataset.id) });
    await refresh();
  } catch (e) {
    notify(e.message);
  }
};
setInterval(() => {
  if (
    page === "history" &&
    data.jobs.some((j) => ["pending", "sending"].includes(j.state))
  )
    refresh().catch((e) => notify(e.message));
}, 2000);
init().catch((e) => {
  if (e.message !== "وارد شوید") notify(e.message);
});
