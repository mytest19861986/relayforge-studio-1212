const icon = (k) => '<img alt="" src="/icons/' + k + '.svg">';
const fa = (n) => n.toLocaleString("fa-IR");
const events = {
  login: "ورود به حساب",
  logout: "خروج از حساب",
  profile: "ویرایش حساب",
  create: "ایجاد کاربر",
  resetPassword: "بازنشانی رمز",
  toggle: "تغییر وضعیت حساب",
  publish: "ثبت انتشار",
  cancel: "لغو انتشار",
  retry: "تلاش مجدد",
  ai: "بازنویسی متن",
  pull: "دریافت پیام",
  connect: "اتصال کانال",
  workerError: "اختلال صف",
};
function sidebar() {
  const { admin, label, login } = data.me;
  const menu = [
    ["home", "layout-dashboard", "نمای کلی"],
    ...(admin ? [["team", "users", "مدیریت کاربران"]] : []),
    ["compose", "square-pen", "میز انتشار"],
    ["channels", "radio", "کانال‌ها"],
    ["calendar", "calendar-days", "تقویم انتشار"],
    ["history", "history", "تاریخچه و صف"],
    ["activity", "activity", "گزارش فعالیت"],
    ["account", "settings", "تنظیمات حساب"],
  ];
  document.querySelector("nav").innerHTML = menu
    .map(
      ([key, i, title]) =>
        `<button data-page="${key}">${icon(i)}${title}</button>`,
    )
    .join("");
  $("identity").innerHTML =
    `<b>${esc(label.charAt(0))}</b><div>${esc(label)}<small>${admin ? "سوپرادمین" : "کاربر"} · ${esc(login)}</small></div>`;
  $("avatar").textContent = label.charAt(0);
  $("avatar").onclick = () => navigate("account");
  $("alerts").onclick = () => {
    $("filter").value = "issues";
    $("search").value = "";
    navigate("history");
  };
  $("reload").onclick = async () => {
    try {
      await refresh();
      panel(page);
      notify("اطلاعات به‌روز شد");
    } catch (e) {
      notify(e.message);
    }
  };
  $("filter").innerHTML =
    '<option value="">همه وضعیت‌ها</option><option value="issues">نیازمند بررسی</option>' +
    [
      "sent",
      "pending",
      "sending",
      "failed",
      "unknown",
      "cancelled",
      ...(demo ? ["simulated"] : []),
    ]
      .map((k) => `<option value="${k}">${statuses[k]}</option>`)
      .join("");
  $("search").oninput = $("filter").onchange = renderHistory;
  $("download").onclick = () => {
    const csv = [
      ["شناسه", "مقصد", "وضعیت", "زمان"],
      ...filtered().map((j) => [
        j.id,
        j.dest,
        statuses[j.state],
        new Date(j.due).toISOString(),
      ]),
    ]
      .map((r) => r.join(","))
      .join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob(["\ufeff", csv], { type: "text/csv" }),
    );
    link.download = "relayforge.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  $("findUser").oninput = people;
  $("dismiss").onclick = () => $("manage").close();
}
function filtered() {
  const f = $("filter").value;
  return data.jobs.filter(
    (j) =>
      (!f ||
        (f === "issues"
          ? ["unknown", "failed"].includes(j.state)
          : j.state === f)) &&
      (
        j.content +
        " " +
        j.dest +
        " " +
        (data.channels.find((c) => c.id === j.dest)?.name || "")
      )
        .toLowerCase()
        .includes($("search").value.trim().toLowerCase()),
  );
}
function panel(id) {
  $("crumb").textContent =
    (data.me.admin ? "پنل سوپرادمین" : "پنل کاربری") +
    "   /   " +
    document.querySelector('[data-page="' + id + '"]').textContent;
  $("top").hidden = false;
  $("alerts").classList.toggle(
    "dot",
    data.jobs.some((j) => ["failed", "unknown"].includes(j.state)),
  );
  if (id === "home") dashboard();
  if (id === "calendar") calendar();
  if (id === "team") people();
  if (id === "account") {
    $("profile").reset();
    $("profile").elements.label.value = data.me.label;
  }
  if (id === "activity")
    $("events").innerHTML = data.audit
      .map(
        (a) =>
          `<div class="line">${icon("activity")}<strong>${events[a.action] || esc(a.action)}</strong><span>${esc(a.actor)} ${esc(a.target)}</span><time>${date(a.stamp)}</time></div>`,
      )
      .join("");
}
function graph() {
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - 6 + i);
    if (data.me.admin) {
      const key = [
        d.getFullYear(),
        String(d.getMonth() + 1).padStart(2, "0"),
        String(d.getDate()).padStart(2, "0"),
      ].join("-");
      const rows = data.users.flatMap((u) =>
        u.days.filter((r) => r.day === key),
      );
      return {
        label: d.toLocaleDateString("fa-IR", { weekday: "short" }),
        total: rows.reduce((n, r) => n + r.total, 0),
        bad: rows.reduce((n, r) => n + r.bad, 0),
      };
    }
    const list = data.jobs.filter(
      (j) =>
        new Date(j.due).toDateString() === d.toDateString() &&
        j.due <= Date.now() &&
        !["pending", "cancelled", "sending"].includes(j.state),
    );
    return {
      label: d.toLocaleDateString("fa-IR", { weekday: "short" }),
      total: list.length,
      bad: list.filter((j) => ["unknown", "failed"].includes(j.state)).length,
    };
  });
  const max = 4 * Math.ceil(Math.max(4, ...days.map((d) => d.total)) / 4);
  return `<svg class="plot" viewBox="0 0 560 205" role="img" aria-label="نمودار هفت روز">${[0, 1, 2, 3, 4].map((i) => `<path d="M32 ${160 - i * 35}H550" stroke="#e6ebf4" stroke-dasharray="4 4"/><text x="15" y="${165 - i * 35}">${fa(Math.round((max * i) / 4))}</text>`).join("")}${days.map(({ label, total, bad }, i) => `<g transform="translate(${70 + i * 73} 0)"><title>${label} · ${fa(total)}</title><rect x="-18" y="${160 - (total * 140) / max}" width="36" height="${(total * 140) / max}" rx="7" fill="#6554e8"/><rect x="-18" y="${160 - (bad * 140) / max}" width="36" height="${(bad * 140) / max}" rx="4" fill="#ff996d"/><text y="190">${label}</text></g>`).join("")}</svg>`;
}
let focusDay = new Date();
function calendar() {
  const start = new Date(focusDay);
  start.setDate(start.getDate() - ((start.getDay() + 1) % 7));
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    return d;
  });
  const rows = (d) =>
    data.jobs
      .filter((j) => new Date(j.due).toDateString() === d.toDateString())
      .sort((a, b) => a.due - b.due);
  $("calendar").innerHTML =
    `<h1>تقویم انتشار</h1><article class="card"><div class="row"><button id="prev">هفته قبل</button><button id="today">امروز</button><button id="next">هفته بعد</button></div><p>${start.toLocaleDateString("fa-IR", { dateStyle: "long" })} تا ${days[6].toLocaleDateString("fa-IR", { dateStyle: "long" })}</p><div class="week">${days.map((d, i) => `<button data-index="${i}" class="${d.toDateString() === focusDay.toDateString() ? "selected" : ""}">${d.toLocaleDateString("fa-IR", { weekday: "short" })}<em>${d.toLocaleDateString("fa-IR", { day: "numeric" })}</em><small>${fa(rows(d).length)} مورد</small></button>`).join("")}</div></article><article class="card"><h2>${focusDay.toLocaleDateString("fa-IR", { dateStyle: "full" })}</h2>${
      rows(focusDay)
        .map(
          (j) =>
            `<div class="line"><time>${date(j.due)}</time><strong>${esc(j.content.slice(0, 60))}</strong><span>${esc(j.dest)}</span><mark class="${j.state}">${statuses[j.state]}</mark></div>`,
        )
        .join("") || "<p>برای این روز انتشاری ثبت نشده است.</p>"
    }<button class="link" id="calendarNew">میز انتشار ←</button></article>`;
  $("calendarNew").onclick = () => navigate("compose");
  $("calendar")
    .querySelectorAll("[data-index]")
    .forEach(
      (btn) =>
        (btn.onclick = () => {
          focusDay = days[btn.dataset.index];
          calendar();
        }),
    );
  $("prev").onclick = () => {
    focusDay.setDate(focusDay.getDate() - 7);
    calendar();
  };
  $("next").onclick = () => {
    focusDay.setDate(focusDay.getDate() + 7);
    calendar();
  };
  $("today").onclick = () => {
    focusDay = new Date();
    calendar();
  };
}
function dashboard() {
  const { jobs, users, channels, me } = data;
  const count = (s) => jobs.filter((j) => s.includes(j.state)).length;
  const sum = (k) => users.reduce((n, u) => n + u[k], 0);
  const metrics = me.admin
    ? [
        ["کاربران فعال", sum("enabled"), "users"],
        ["کل کانال‌ها", sum("channels"), "radio"],
        ["در صف سیستم", sum("pending"), "clock"],
        ["نیازمند بررسی", sum("issues"), "circle-alert"],
      ]
    : [
        ["کانال‌های من", channels.length, "radio"],
        [
          demo ? "شبیه‌سازی شده" : "منتشر شده",
          count([demo ? "simulated" : "sent"]),
          "send",
        ],
        ["در صف", count(["pending"]), "clock"],
        ["نیازمند بررسی", count(["failed", "unknown"]), "circle-alert"],
      ];
  $("home").innerHTML =
    `<div class="title"><div><h1>${me.admin ? "نمای کلی سامانه" : "داشبورد من"}</h1><p>${new Date().toLocaleDateString("fa-IR", { dateStyle: "full" })}</p></div><button class="primary" data-go="${me.admin ? "team" : "compose"}">${icon("plus")}${me.admin ? "افزودن کاربر" : "انتشار جدید"}</button></div>
<div class="metrics">${metrics.map(([title, n, i]) => `<article class="card"><i>${icon(i)}</i><div>${title}<em>${fa(n)}</em></div></article>`).join("")}</div>
<div class="charts"><article class="card"><h2>عملکرد انتشار ${me.admin ? "سامانه" : "من"} <small>۷ روز اخیر</small></h2><div class="legend">${demo ? "شبیه‌سازی" : "انتشار موفق"} <span>نیازمند بررسی</span></div>${graph()}</article>
<article class="card"><h2>کانال‌های ${me.admin ? "سامانه" : "من"}</h2>${["Telegram", "Bale", "Eitaa"].map((k, i) => `<div class="line platform"><b>${icon(["send", "message-circle", "messages-square"][i])}</b>${["تلگرام", "بله", "ایتا"][i]}<time>${fa(me.admin ? users.reduce((n, u) => n + (u.platforms[k] || 0), 0) : channels.filter((c) => c.platform === k).length)} کانال</time></div>`).join("")}<button class="link" data-go="channels">کانال‌های من ←</button></article></div>
<article class="card"><h2>انتشارهای اخیر من<button class="link" data-go="history">نمایش همه ←</button></h2>${
      jobs
        .slice(0, 5)
        .map(
          (j) =>
            `<div class="line recent"><strong>${esc(j.content.slice(0, 48))}</strong><span>${esc(channels.find((c) => c.id === j.dest)?.name || j.dest)}</span><time>${date(j.due)}</time><mark class="${j.state}">${statuses[j.state]}</mark></div>`,
        )
        .join("") || "<p>هنوز پیامی ثبت نشده است. ابتدا یک کانال متصل کنید.</p>"
    }</article>`;
  $("home")
    .querySelectorAll("[data-go]")
    .forEach((el) => (el.onclick = () => navigate(el.dataset.go)));
}
function people() {
  $("people").innerHTML =
    data.users
      .filter((u) =>
        (u.label + " " + u.login).includes($("findUser").value.trim()),
      )
      .map(
        (u) =>
          `<div class="line user"><strong>${esc(u.label)}<small>${u.login}</small></strong><mark class="${u.enabled ? "sent" : "failed"}">${u.enabled ? "فعال" : "تعلیق"}</mark><span>${fa(u.channels)} کانال · ${fa(u.jobs)} انتشار · ${fa(u.pending)} در صف · ${fa(u.issues)} خطا</span>${u.login === "admin" ? "سوپرادمین" : `<button data-target="${u.login}" data-action="resetPassword">رمز جدید</button><button data-target="${u.login}" data-action="toggle">${u.enabled ? "تعلیق" : "فعال‌سازی"}</button>`}</div>`,
      )
      .join("") || "موردی پیدا نشد";
  $("people").onclick = (e) => {
    const { target, action } = e.target.dataset;
    if (!action) return;
    $("change").reset();
    $("managementError").textContent = "";
    $("manageTitle").textContent = e.target.textContent + " • " + target;
    $("manageText").textContent =
      action === "toggle"
        ? "در زمان تعلیق، ورود و اجرای صف متوقف می‌شود. بعد از فعال‌سازی، کارهای عقب‌افتاده اجرا می‌شوند."
        : "نشست‌های قبلی کاربر بسته می‌شوند.";
    $("change").elements.password.disabled = $(
      "change",
    ).elements.password.hidden = action === "toggle";
    $("change").elements.password.required = action !== "toggle";
    $("change").onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        await api(action, {
          login: target,
          password: $("change").elements.password.value,
        });
        $("manage").close();
        await refresh();
        people();
      } catch (err) {
        $("managementError").textContent = err.message;
      }
    };
    $("manage").showModal();
  };
}
window.addEventListener("DOMContentLoaded", () => {
  for (const id of ["create", "profile"])
    bind(
      id,
      async () => {
        await api(id, Object.fromEntries(new FormData($(id))));
        $(id).reset();
        await refresh();
        $("identity").querySelector("div").firstChild.textContent =
          data.me.label;
        panel(page);
        notify("اطلاعات ذخیره شد");
      },
      "submit",
    );
});
