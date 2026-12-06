
const SITE = "https://informatics.mccme.ru";
const MODEL = "@cf/meta/llama-3.1-8b-instruct";

function decode(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function cleanHTML(html) {
  return decode(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
  ).trim();
}

function getLinks(html, base) {
  const links = [];
  const regex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = regex.exec(html)) !== null) {
    try {
      const url = new URL(match[1], base);
      const title = cleanHTML(match[2]);

      if (
        url.hostname === "informatics.mccme.ru" &&
        url.pathname.includes("/mod/statements/view.php") &&
        title.length > 1
      ) {
        links.push({ url: url.href, title });
      }
    } catch {}
  }

  return links;
}

async function getPage(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "CodeAI-PRO/1.0"
    }
  });

  if (!response.ok) {
    throw new Error("Informatics вернул ошибку: " + response.status);
  }

  return await response.text();
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.AI) {
      return Response.json(
        { error: "Не подключена бесплатная нейросеть Cloudflare AI." },
        { status: 500 }
      );
    }

    const body = await request.json();
    const topic = Number(body.topic || 4);
    const suppliedUrl = body.url || SITE + "/course/view.php?id=156";

    if (!Number.isInteger(topic) || topic < 1 || topic > 16) {
      return Response.json(
        { error: "Номер темы должен быть от 1 до 16." },
        { status: 400 }
      );
    }

    const start = new URL(suppliedUrl);

    if (
      start.hostname !== "informatics.mccme.ru" ||
      !["/course/view.php", "/mod/statements/view.php"].includes(start.pathname)
    ) {
      return Response.json(
        { error: "Разрешены только страницы курса Informatics." },
        { status: 400 }
      );
    }

    let html = await getPage(start.href);

    // Если передана страница курса, ищем ссылку на задачи нужной темы.
    if (start.pathname === "/course/view.php") {
      const anchors = [
        ...html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)
      ];

      let found = false;

      for (let i = 0; i < anchors.length; i++) {
        const heading = cleanHTML(anchors[i][2]);

        if (heading.includes("Тема " + topic)) {
          for (let j = i + 1; j < anchors.length && j <= i + 8; j++) {
            const label = cleanHTML(anchors[j][2]);
            const candidate = new URL(anchors[j][1], SITE);

            if (
              label.toLowerCase().includes("задачи") &&
              candidate.hostname === "informatics.mccme.ru" &&
              candidate.pathname === "/mod/statements/view.php"
            ) {
              html = await getPage(candidate.href);
              found = true;
              break;
            }
          }
        }

        if (found) break;
      }

      if (!found) {
        return Response.json({
          error: "Не удалось автоматически найти задачи этой темы. Вставь прямую ссылку на страницу задач."
        }, { status: 404 });
      }
    }

    // Ищем доступные ссылки на отдельные задания.
    const links = getLinks(html, start.href);
    const unique = [...new Map(links.map(x => [x.url, x])).values()]
      .slice(0, 30);

    const tasks = [];

    if (unique.length > 0) {
      for (const link of unique) {
        try {
          const taskHTML = await getPage(link.url);
          const text = cleanHTML(taskHTML).slice(0, 5000);

          if (text.length > 30) {
            tasks.push({
              title: link.title,
              statement: text
            });
          }
        } catch {}
      }
    }

    // Если список ссылок не найден, обрабатываем саму страницу.
    if (tasks.length === 0) {
      const text = cleanHTML(html).slice(0, 7000);

      if (text.length < 100) {
        throw new Error("Не удалось прочитать условия задач.");
      }

      tasks.push({
        title: "Задания выбранной темы",
        statement: text
      });
    }

    const input = tasks.map((task, i) =>
      `ЗАДАНИЕ ${i + 1}: ${task.title}\n${task.statement}`
    ).join("\n\n");

    const answer = await env.AI.run(MODEL, {
      messages: [
        {
          role: "system",
          content: `Ты помощник по школьной информатике.
Решай задачи на Python 3.
Для каждой задачи создай отдельное готовое решение.
Не добавляй длинных объяснений.
Соблюдай формат ввода и вывода из условия.
Не выдумывай отсутствующие условия.
Если условие неполное, укажи это.
Ответ оформляй с нумерацией задач и блоками кода.`
        },
        {
          role: "user",
          content: "Реши следующие задания:\n\n" + input
        }
      ],
      max_tokens: 5000
    });

    return Response.json({
      success: true,
      topic,
      count: tasks.length,
      tasks,
      solutions: answer.response || "Модель не вернула ответ."
    });

  } catch (error) {
    return Response.json(
      { error: error.message || "Неизвестная ошибка сервера." },
      { status: 500 }
    );
  }
}
