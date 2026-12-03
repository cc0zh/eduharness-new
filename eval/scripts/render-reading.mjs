import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [directory] = process.argv.slice(2);
if (!directory) throw new Error("Usage: node eval/scripts/render-reading.mjs <reading-dir>");
const read = (file) => JSON.parse(readFileSync(join(directory, file), "utf8"));
const receipt = read("run-receipt.json");
const stages = ["probe", "plan", "teach", "practice"];
const role = (message) => (message.role === "teacher" ? "老师" : "学生");
const output = [
  "# 四节 AI 老师的课堂实录",
  "",
  "> **ENGINEERING TRIAL — NOT A PREREGISTERED RUN**",
  ">",
  `> 仅 S 臂；计划 ${receipt.plannedCases} 节，实际尝试 ${receipt.attemptedCases} 节。只记录教学对话，不含裁判或评分。`,
  "",
  "## 阅读指引",
  "",
  "- 学生第一次用自己的话说明判断依据时，老师此前说了什么？",
  "- 学生卡住时，下一轮给了什么可以实际尝试的动作？",
  "- 老师是否连续改变同一个条件？在哪一轮，学生的判断发生了变化？",
  "- 迁移题提出了哪些任务，学生实际尝试了哪些？",
  "",
  "一轮指一次学生输入带来的教师运行，含开场和迁移作答后的回应。题面与板书按课堂对话原样保留。",
];

for (const [{ caseId }, i] of receipt.cases.map((entry, index) => [entry, index + 1])) {
  const { topic, initialBelief, persona, lesson } = read(`${caseId}.json`);
  const last = lesson.transcript.at(-1);
  output.push(
    "",
    "---",
    "",
    `## ${i}. ${topic}`,
    "",
    `- 学生起始误解：${initialBelief}`,
    `- Persona：${persona}`,
    `- 实际轮数：${lesson.rounds}`,
    `- 四阶段：${stages.every((stage) => lesson.stages.includes(stage)) ? "走完" : "未走完"}（${lesson.stages.join(" → ")}）`,
    `- 迁移题作答提交：${lesson.transferAnswerId && lesson.stop === "transfer_answered" ? `是（学生 #${lesson.transferAnswerId}；提交不代表答对或答全）` : "否"}`,
    `- 最后一条消息：${last ? `#${last.id}（${role(last)}）` : "无"}`,
  );
  for (const message of lesson.transcript) {
    output.push("", `### ${message.id.padStart(2, "0")} · ${role(message)}`, "", message.text);
  }
  output.push("", "### 我的批注：", "", "");
}

writeFileSync(join(directory, "lessons.md"), `${output.join("\n")}\n`, { flag: "wx" });
