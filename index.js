import "dotenv/config";
import fs from "fs";
import { Telegraf, Markup } from "telegraf";

const bot = new Telegraf(process.env.BOT_TOKEN);
const ADMIN_ID = Number(process.env.ADMIN_ID);
const DB_PATH = "./db.json";

const PAGE_SIZE = 6;

// ---------- DB helpers ----------
function loadDB() {
  return JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
}
function saveDB(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}
function isAdmin(ctx) {
  return ctx.from?.id === ADMIN_ID;
}
function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

// ---------- per-user state ----------
const pendingAdd = new Map();  // userId -> { categoryName, title }
const pendingEdit = new Map(); // userId -> { categoryName, itemId }

// ---------- UI builders ----------
function categoriesKeyboard(db, mode = "user") {
  // mode: "user" or "admin"
  const buttons = db.categories.map((c) => [
    Markup.button.callback(`📁 ${c.name}`, `${mode}:cat:${c.name}:0`),
  ]);
  return Markup.inlineKeyboard(buttons);
}

function userCategoryKeyboard(category, page) {
  const totalItems = category.items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const safePage = clamp(page, 0, totalPages - 1);

  const start = safePage * PAGE_SIZE;
  const end = start + PAGE_SIZE;
  const pageItems = category.items.slice(start, end);

  const rows = pageItems.map((it) => [
    Markup.button.callback(`🎬 ${it.title}`, `send:${category.name}:${it.id}`),
  ]);

  // nav row
  const nav = [];
  if (safePage > 0) nav.push(Markup.button.callback("⬅️ Prev", `user:cat:${category.name}:${safePage - 1}`));
  nav.push(Markup.button.callback(`📄 ${safePage + 1}/${totalPages}`, "noop"));
  if (safePage < totalPages - 1) nav.push(Markup.button.callback("Next ➡️", `user:cat:${category.name}:${safePage + 1}`));
  if (nav.length) rows.push(nav);

  rows.push([Markup.button.callback("⬅️ Back to categories", "back:usercats")]);
  return Markup.inlineKeyboard(rows);
}

function adminManageKeyboard(category, page) {
  const totalItems = category.items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const safePage = clamp(page, 0, totalPages - 1);

  const start = safePage * PAGE_SIZE;
  const end = start + PAGE_SIZE;
  const pageItems = category.items.slice(start, end);

  const rows = [];
  for (const it of pageItems) {
    rows.push([
      Markup.button.callback(`🎬 ${it.title}`, `send:${category.name}:${it.id}`),
    ]);
    rows.push([
      Markup.button.callback("✏️ Edit", `edit:${category.name}:${it.id}`),
      Markup.button.callback("🗑 Delete", `delask:${category.name}:${it.id}`),
    ]);
  }

  const nav = [];
  if (safePage > 0) nav.push(Markup.button.callback("⬅️ Prev", `admin:cat:${category.name}:${safePage - 1}`));
  nav.push(Markup.button.callback(`📄 ${safePage + 1}/${totalPages}`, "noop"));
  if (safePage < totalPages - 1) nav.push(Markup.button.callback("Next ➡️", `admin:cat:${category.name}:${safePage + 1}`));
  if (nav.length) rows.push(nav);

  rows.push([Markup.button.callback("⬅️ Back to admin categories", "back:admincats")]);
  return Markup.inlineKeyboard(rows);
}

// ---------- Commands ----------
bot.start(async (ctx) => {
  const db = loadDB();
  await ctx.reply("Choose a category:", categoriesKeyboard(db, "user"));
});

// Admin: manage panel
bot.command("admin", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply("Not allowed.");
  const db = loadDB();
  return ctx.reply("Admin panel: choose a category to manage:", categoriesKeyboard(db, "admin"));
});

// Admin: /add Forex My Video Title
bot.command("add", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply("Not allowed.");

  const text = ctx.message.text || "";

  // Supports:
  // /add "Forex" "My Video Title"
  // /add "Forex", "My Video Title"
  const match = text.match(/^\/add\s+"([^"]+)"\s*,?\s*"([^"]+)"\s*$/i);

  if (!match) {
    return ctx.reply(
      'Usage:\n/add "Category" "Video Title"\nExample:\n/add "Forex" "Lesson 1 - Introduction"\n\nThen send the video.'
    );
  }

  const categoryName = match[1].trim();
  const title = match[2].trim();

  pendingAdd.set(ctx.from.id, { categoryName, title });

  return ctx.reply(`✅ Now send the video for:\nCategory: ${categoryName}\nTitle: ${title}`);
});

// Admin uploads video -> save file_id.
bot.on("video", async (ctx) => {
  if (!isAdmin(ctx)) return;

  const add = pendingAdd.get(ctx.from.id);
  if (add) {
    const file_id = ctx.message.video.file_id;
    const db = loadDB();

    const category = db.categories.find(
      (c) => c.name.toLowerCase() === add.categoryName.toLowerCase()
    );
    if (!category) {
      pendingAdd.delete(ctx.from.id);
      return ctx.reply(`❌ Category not found: ${add.categoryName}`);
    }

    category.items.push({
      id: Date.now().toString(),
      title: add.title,
      type: "video",
      file_id,
    });

    saveDB(db);
    pendingAdd.delete(ctx.from.id);
    return ctx.reply(`✅ Saved: ${add.title}`);
  }

  // If admin is editing title, ignore video uploads
});

// Admin edits title by sending text after pressing ✏️ Edit
bot.on("text", async (ctx) => {
  if (!isAdmin(ctx)) return;

  const edit = pendingEdit.get(ctx.from.id);
  if (!edit) return;

  // prevent commands from being treated as new title
  if (ctx.message.text.startsWith("/")) return;

  const newTitle = ctx.message.text.trim();
  if (!newTitle) return ctx.reply("Title cannot be empty. Send a new title.");

  const db = loadDB();
  const category = db.categories.find(
    (c) => c.name.toLowerCase() === edit.categoryName.toLowerCase()
  );
  const item = category?.items.find((i) => i.id === edit.itemId);

  if (!item) {
    pendingEdit.delete(ctx.from.id);
    return ctx.reply("Item not found (maybe deleted).");
  }

  item.title = newTitle;
  saveDB(db);
  pendingEdit.delete(ctx.from.id);

  return ctx.reply(`✅ Title updated to:\n${newTitle}`);
});

// ---------- Buttons ----------
bot.action("noop", async (ctx) => ctx.answerCbQuery());

// Back buttons
bot.action("back:usercats", async (ctx) => {
  const db = loadDB();
  await ctx.answerCbQuery();
  return ctx.editMessageText("Choose a category:", categoriesKeyboard(db, "user"));
});

bot.action("back:admincats", async (ctx) => {
  if (!isAdmin(ctx)) return;
  const db = loadDB();
  await ctx.answerCbQuery();
  return ctx.editMessageText("Admin panel: choose a category to manage:", categoriesKeyboard(db, "admin"));
});

// user:cat:<name>:<page>
bot.action(/user:cat:(.+):(\d+)/, async (ctx) => {
  const catName = ctx.match[1];
  const page = Number(ctx.match[2]);

  const db = loadDB();
  const category = db.categories.find((c) => c.name === catName);

  await ctx.answerCbQuery();
  if (!category) return ctx.reply("Category not found.");

  const totalItems = category.items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const safePage = clamp(page, 0, totalPages - 1);

  const header =
    `📁 ${category.name}\n` +
    (totalItems ? `Choose a video (page ${safePage + 1}/${totalPages}):` : "No videos yet.");

  return ctx.editMessageText(header, userCategoryKeyboard(category, safePage));
});

// admin:cat:<name>:<page>
bot.action(/admin:cat:(.+):(\d+)/, async (ctx) => {
  if (!isAdmin(ctx)) return;

  const catName = ctx.match[1];
  const page = Number(ctx.match[2]);

  const db = loadDB();
  const category = db.categories.find((c) => c.name === catName);

  await ctx.answerCbQuery();
  if (!category) return ctx.reply("Category not found.");

  const totalItems = category.items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const safePage = clamp(page, 0, totalPages - 1);

  const header =
    `🛠 Admin Managing: ${category.name}\n` +
    (totalItems ? `Page ${safePage + 1}/${totalPages}` : "No videos yet.");

  return ctx.editMessageText(header, adminManageKeyboard(category, safePage));
});

// send:<CategoryName>:<id>
bot.action(/send:(.+):(.+)/, async (ctx) => {
  const catName = ctx.match[1];
  const itemId = ctx.match[2];

  const db = loadDB();
  const category = db.categories.find((c) => c.name === catName);
  const item = category?.items.find((i) => i.id === itemId);

  await ctx.answerCbQuery();
  if (!item) return ctx.reply("File not found.");

  return ctx.replyWithVideo(item.file_id, { caption: item.title });
});

// edit:<CategoryName>:<id>
bot.action(/edit:(.+):(.+)/, async (ctx) => {
  if (!isAdmin(ctx)) return;

  const catName = ctx.match[1];
  const itemId = ctx.match[2];

  const db = loadDB();
  const category = db.categories.find((c) => c.name === catName);
  const item = category?.items.find((i) => i.id === itemId);

  await ctx.answerCbQuery();
  if (!item) return ctx.reply("Item not found.");

  pendingEdit.set(ctx.from.id, { categoryName: catName, itemId });

  return ctx.reply(
    `✏️ Editing title for:\n"${item.title}"\n\nNow send the NEW title as a normal message (not a command).`
  );
});

// delask:<CategoryName>:<id>  (ask confirmation)
bot.action(/delask:(.+):(.+)/, async (ctx) => {
  if (!isAdmin(ctx)) return;

  const catName = ctx.match[1];
  const itemId = ctx.match[2];

  const db = loadDB();
  const category = db.categories.find((c) => c.name === catName);
  const item = category?.items.find((i) => i.id === itemId);

  await ctx.answerCbQuery();
  if (!item) return ctx.reply("Item not found.");

  const kb = Markup.inlineKeyboard([
    [
      Markup.button.callback("✅ Yes, delete", `delyes:${catName}:${itemId}`),
      Markup.button.callback("❌ Cancel", "noop"),
    ],
  ]);

  return ctx.reply(`Delete this?\n🎬 ${item.title}`, kb);
});

// delyes:<CategoryName>:<id>  (delete)
bot.action(/delyes:(.+):(.+)/, async (ctx) => {
  if (!isAdmin(ctx)) return;

  const catName = ctx.match[1];
  const itemId = ctx.match[2];

  const db = loadDB();
  const category = db.categories.find((c) => c.name === catName);

  await ctx.answerCbQuery();

  if (!category) return ctx.reply("Category not found.");

  const before = category.items.length;
  category.items = category.items.filter((i) => i.id !== itemId);
  const after = category.items.length;

  if (before === after) return ctx.reply("Item not found (maybe already deleted).");

  saveDB(db);
  return ctx.reply("🗑 Deleted successfully.");
});

// ---------- Run ----------
bot.launch();
console.log("✅ Bot running...");

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));

import express from "express";

const app = express();
const PORT = process.env.PORT || 3000;

app.get("/", (req, res) => res.send("OK"));
app.get("/health", (req, res) => res.json({ status: "ok" }));

app.listen(PORT, () => console.log("HTTP server listening on", PORT));