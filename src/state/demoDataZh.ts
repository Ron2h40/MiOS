import type { Data } from "./store";

/**
 * The demo's made-up person in Simplified Chinese: every name, title and label
 * the made-up data uses, English to Chinese. MiOS's own screens stay in English.
 * Add a line here when the made-up data gets new text.
 */
export const DEMO_ZH: Record<string, string> = {
  // Finished tasks
  "Answer client emails": "回复客户邮件",
  "Review Kim's draft": "审阅小林的初稿",
  "Prepare meeting notes": "准备会议笔记",
  "Fix the budget sheet": "修改预算表",
  "Plan next sprint": "规划下一轮冲刺",
  "Write project update": "写项目进展",
  "Call the supplier": "给供应商打电话",
  "Read the onboarding doc": "阅读入职文档",
  "Pick up a package": "取快递",
  "Pay the electricity bill": "交电费",
  "Call grandma": "给奶奶打电话",
  "Cook dinner": "做晚饭",
  "Renew library books": "续借图书馆的书",
  "Book a haircut": "预约理发",
  "Take out the recycling": "倒可回收垃圾",
  "Vacuum the living room": "给客厅吸尘",
  "Water the plants": "给植物浇水",
  "Wash the dishes": "洗碗",
  "Change the bed sheets": "换床单",
  "Clean the bathroom": "打扫卫生间",

  // Running now, and its steps
  "Write the weekly report": "写周报",
  "List what got done": "列出已完成的事",
  "Note what's blocked": "记下卡住的事",
  "Send it to the team": "发给团队",

  // The queue
  "Pay the phone bill": "交话费",
  "Clean the kitchen": "打扫厨房",
  "Reply to Alex about the trip": "回复阿杰旅行的事",
  "Submit the expense report": "提交报销单",
  "Receipts from Jordan": "王磊的发票",
  "Finish slides for Thursday's meeting": "做完周四会议的幻灯片",
  "Groceries for the week": "买一周的菜",
  Laundry: "洗衣服",
  "Book dentist appointment": "预约牙医",
  "Update the project plan": "更新项目计划",
  "Get budget sign-off from Sam": "找老陈批预算",
  "Follow up on expense claim": "跟进报销申请",
  "Reply from finance": "财务的回复",
  "Take a short walk": "散散步",

  // Medicine, calendar, protected time
  "Vitamin D": "维生素 D",
  "Demo calendar": "演示日历",
  "Team stand-up": "团队站会",
  "Lunch with Mia": "和小美吃午饭",
  "Corner café": "街角咖啡馆",
  "Study group": "学习小组",
  Sleep: "睡觉",
};

const zh = (text: string): string => DEMO_ZH[text] ?? text;

/** The made-up data with its own text in Chinese. */
export const demoDataInChinese = (data: Data): Data => ({
  ...data,
  tasks: data.tasks.map((t) => ({
    ...t,
    title: zh(t.title),
    steps: t.steps?.map((st) => ({ ...st, title: zh(st.title) })),
    blockedBy: t.blockedBy.map((b) => ("label" in b ? { ...b, label: zh(b.label) } : b)),
  })),
  meds: data.meds.map((m) => ({ ...m, name: zh(m.name) })),
  calendarSources: data.calendarSources.map((c) => ({ ...c, name: zh(c.name) })),
  calendarEvents: data.calendarEvents.map((e) => ({ ...e, title: zh(e.title), location: e.location && zh(e.location) })),
  repeats: data.repeats.map((r) => ({ ...r, template: { ...r.template, title: zh(r.template.title) } })),
  settings: { ...data.settings, protectedBlocks: data.settings.protectedBlocks.map((b) => ({ ...b, label: zh(b.label) })) },
});
