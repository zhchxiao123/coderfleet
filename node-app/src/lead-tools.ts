// The tools 领航's model is given, as it is told them (names, words, parameters): looking at conversations and tasks, writing a
// task, dispatching work, 定时 and cards. What each does when called is lead.ts's.
import { questionsFrom, entries, text } from './state.js';
import { type ToolSpec } from './lead-engine.js';
import { TASK_TEXT, UI_CHECKS } from './lead-progress.js';
import { DIFFICULTIES, type DispatchRules } from './conf.js';
import { UI_PLAYBOOK } from './lead-files.js';
import { ruledModels } from './lead-work.js';
import type { LeadQuestion } from './lead-types.js';
export { PRESENT_UI } from './rich-ui.js';

/** read_conversation: how many turns it shows unless asked (and at most), and how much of one answer at a time. */
export const TURNS_SHOWN = 6;
export const TURNS_MOST = 12;

export const str = { type: 'string' };
export const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = Object.keys(properties)): ToolSpec =>
  ({ name, description, parameters: { type: 'object', properties, required } });
export const LOOK: readonly ToolSpec[] = [
  tool('read_conversation', '读一个对话：用户说了什么、AI 回答了什么、用了哪些工具。默认是最近几轮的概览；first、count 读指定轮次详情，turn、offset 读某一轮很长的回答。', {
    conversation: { ...str, description: '对话 ID' },
    first: { type: 'integer', description: '从第几轮读起（1 是最早的一轮）；不写就是最近几轮' },
    count: { type: 'integer', description: '读几轮，最多 ' + TURNS_MOST + '；不写是 ' + TURNS_SHOWN },
    turn: { type: 'integer', description: '只读这一轮的回答（回答太长、上面没给全时用）' },
    offset: { type: 'integer', description: '和 turn 一起用：从回答的第几个字读起' },
  }, ['conversation']),
  tool('job_status', '一个对话里在独立分支上做的那件活的状态：开着还是关了、复审结论（领航派的分支）、改了哪些文件。', { conversation: { ...str, description: '对话 ID' } }),
  tool('read_file', '读一个对话里的文件：用户在那个对话里附上的、或那里的 AI 发出的（路径照 read_conversation 列出的写）。图片给你看，文本给你内容。', {
    conversation: { ...str, description: '对话 ID' }, path: { ...str, description: '文件路径，相对项目' } }),
];
/** The task list and one task, as a run of the user's and a run nobody asked for (a patrol, an alarm, the brief) read them. */
export const TASK_LOOK: readonly ToolSpec[] = [
  tool('list_tasks', '在当前范围内按标题、目标、项目、频道或执行对话搜索任务。可筛选等用户的（wait：有卡片要他定，或成果等他验收）、停着的（held：没人在推进）、正在做（run，含你在核对的）、建议、稍后、历史或有成果的任务。每页最多 20 件，有 next 时用其值作 offset。', {
    query:str, status:{type:'string',enum:['wait','held','run','suggested','later','done','results']}, offset:{type:'integer',minimum:0},
  }, []),
  tool('read_task', '按任务 ID 查看它现在在哪一步、摘要、步骤、待决定的问题、执行对话和成果文件。汇报工作前先核实状态，按任务的交付约定报告完成状态。', {task:str}),
];
/**
 * What a task says of itself is written by the conversation kept for it, with this tool: its summary, what comes next, a line
 * of 决定与更新, its steps. Where each step stands is read from what is the case (lead-progress.ts `stepStates`), not written.
 */
const criteria = { type:'array', maxItems:32, items:{type:'string',maxLength:240}, description:'整件任务的独立必验项，按顺序编号 A1、A2 等。人工验收由 confirm 表示，不写成测试项。首次派发列全，后续 update_task 仅追加用户新增的要求，不重复、不自行删减。用户可说“延期 A2”或“恢复 A2”。' };
export const UPDATE_TASK = tool('update_task', '写这件任务自己的内容，用户在任务页上看到的就是这些：摘要（做到哪了、结论是什么）、下一步、决定与更新里的一行、步骤。开工时列步骤；有进展、做了决定、情况变了就更新。只写有依据的；每一步现在是在做、等用户、没过还是做完，页面按对话和卡片的实际情况显示，不用你写。', {
  criteria,
  summary: { ...str, description: '摘要：这件事现在做到哪、结论是什么，给没看过过程的人看，最多 ' + TASK_TEXT.summary + ' 字。没有新内容就不写' },
  next: { ...str, description: '下一步是什么、谁来做，一句话' },
  update: { ...str, description: '记进「决定与更新」的一行：你做了什么决定、依据是什么，或者发生了什么，一两句话' },
  title: { ...str, description: '只在这件任务的标题还是从用户原话里截出来的时候写（「这件任务」里 titled 为 false）：一句几个字到十几个字的名词短语概括这件事，不照搬原话' },
  steps: { type: 'array', description: '整件任务的步骤，写就写全（会替换原来的），最多 ' + TASK_TEXT.steps + ' 步', items: { type: 'object', properties: {
    text: { ...str, description: '这一步做什么，一句话' },
    by: { ...str, description: '谁做：lead（你自己）、user（要用户定或做）、或这件任务里某个对话的 ID' },
    done: { type: 'boolean', description: '这一步已经做完（对话的步骤：它做完这一步、接着做后面的步骤时才写 true；它交回的最后一步由核对结果决定，不用写）' },
    note: { ...str, description: '这一步的结果或现状，一句话；没有就不写' },
  }, required: ['text', 'by'] } },
}, []);
/** A task 领航 does by itself: opened with this, worked on in its 工作间, handed over for acceptance with deliver_task. */
const AGREEMENT = {
  criteria,
  outcome: { ...str, description: '每次必填。整件任务做到哪一步算交付，列明成果、必验项和排除项。以完整上下文为准，不能扩大授权。' },
  confirm: { type: 'boolean', description: '仅用户明确要求亲自验收时填 true。其他任务达到约定终点、证据齐全并且没有待处理的操作时自动收尾。' },
  resultOnly: { type: 'boolean', description: '交付止于分支、补丁、PR 或结果时填 true。只在任务本身要求集成代码时填 false。更新 PR 不等于合并。' },
};
export const TASK_TITLE = { ...str, description: '任务标题：一句几个字到十几个字的名词短语概括这件事（如「iOS 测试版上传 TestFlight」「README 安装步骤改中文」），列表和对话里用它认这件任务。不要照搬用户原话，不写语气词和「帮我」' };
export const OPEN_TASK = tool('open_task', '这件事你自己读、自己写就能交付（对比、汇总、查原因、写说明：不用改项目文件、不用跑项目的测试或联网）时用：开一件你自己做的任务，不开对话。开了以后把成果文件写到返回的目录里，用 update_task 写步骤和摘要，做完用 deliver_task 交给用户验收。要改代码、跑测试的事用 start_work。', {
  ...AGREEMENT, goal: { ...str, description: '用户要的是什么，照用户的话写完整' }, title: TASK_TITLE }, ['goal']);
/** What an overall check, or 领航's own delivery, says: the same fields, the same bounds (lead-progress.ts `review`). */
export const CHECK_FIELDS = {
  checks: {type:'array',description:'逐项填写验收证据，包括未通过项。只有证据完全来自一个独立对话、与其他分工无关时才填 conversation，否则绑定整件任务。',items:{type:'object',properties:{
    id:str,status:{type:'string',enum:['passed','failed']},evidence:str,conversation:str
  },required:['id','status','evidence']}},
  summary: { ...str, description: '结论，给用户看的摘要：做成了什么、结果是什么。两三句话、一百二十字以内，先说结果；过程和细节在任务页和证据里，不写进来' },
  evidence: { ...str, description: '依据：你自己看到、读到、查到的东西。执行者自己说的不算你验证过的' },
  scopeNote: { ...str, description: '说明验证方式及边界，例如使用模拟数据、未打包、未上真机。只写约定之外的限制，保留在证据里，不会阻止交付' },
  unconfirmed: { ...str, description: '只写约定范围内缺少证据的要求或必要安全检查。没有要求的额外测试和可选复审不属于缺口。都确认了就省略此字段' },
  ui: { type: 'string', enum: [...UI_CHECKS], description: '有界面改动时填，照「' + UI_PLAYBOOK + '」打法核对：passed 表示你这一轮打开过实际运行的截图、看过没问题（没打开过截图会被拒绝）；unconfirmed 表示拿不到截图、没法确认，并在 unconfirmed 里说明。没有界面改动不填' },
};
export const DELIVER_TASK = tool('deliver_task', '你自己做的任务（没有执行对话）做完了：对照目标核对一遍，交付结果。成果文件先写好。没有证据的部分写进 unconfirmed，不要说成确认过。需要手动确认或证据不全时保留待验收。', CHECK_FIELDS, ['summary', 'evidence']);
/** The tools that write the task a run is for (`taskTool`). */
export const TASK_WRITES: ReadonlySet<string> = new Set([UPDATE_TASK.name, OPEN_TASK.name, DELIVER_TASK.name]);
export const READ_PLAYBOOK = tool('read_playbook', '读一套打法的全文。', { name: { ...str, description: '「打法」里的名字' } });
/** A task's name as lists and the thread show it: a short summary 领航 writes, never the user's words copied. */
export const SUGGEST = tool('suggest_task', '提议一件后续任务，用户确认前不执行', { goal: str, title: TASK_TITLE }, ['goal']);
/**
 * How a tool that opens new work says its account, model and 难度: with 派活选模型 set, 领航 judges the 难度 and leaves
 * the account and model to the rules, filling them only when the user named one.
 */
function workFields(rules: DispatchRules): Record<string, unknown> {
  const ruled = rules.order.length > 0 || ruledModels(rules);
  return {
    account: { ...str, description: '项目里的账号名。Copilot、Kiro 和只读 Droid 仅在用户点名时用，必须填账号名。' + (ruled ? '其他账号未点名时按「派活选模型」选择' : '留空用可自动派活的默认账号') },
    model: { ...str, description: '用户点名要用哪个模型时才填（模型 ID，如 opus）；不写就' + (ruledModels(rules) ? '按难度和「派活选模型」选' : '用账号默认的模型') },
    ...(ruledModels(rules) ? { difficulty: { type: 'string', enum: [...DIFFICULTIES], description: '这件活的难易，每次都填：简单（改文案、小修小补）、一般、难（跨模块、要设计或难排查）。模型按它选' } } : {}),
  };
}
export const workRequired = (rules: DispatchRules): string[] => ruledModels(rules) ? ['difficulty'] : [];
/**
 * What a tool that opens new work says of the work itself, besides where it goes: its words, and how it is to be done. Whether it
 * gets its own branch and an independent review are two things said outright, filled from what the user said (`workMode`).
 */
/** start_work inside a task: the task is named already, so no title is asked for. */
export function workSpecInTask(rules: DispatchRules): Record<string, unknown> {
  const { title: _title, ...spec } = workSpec(rules);
  return spec;
}
export function workSpec(rules: DispatchRules): Record<string, unknown> {
  return {
    ...workFields(rules),
    ...AGREEMENT,
    steps: {type:'array',items:str,description:'本对话内按依赖顺序执行的步骤，最多六项。简单工作可省略'},
    check: {...str,description:'本对话交回前如何验证已达到目标，需要什么证据'},
    text: { ...str, description: '要做的事，写完整：这句话就是那个对话的第一条消息' },
    title: TASK_TITLE,
    deliverable: { type: 'string', enum: ['change', 'answer'], description: '每次都填：这件事做完会不会在仓库里留下要合并的改动。会（改代码、写文档、加文件）写 change；只要一个结论或说明、什么文件都不改写 answer（那一轮只读）。不填按 change' },
    branch: { type: 'boolean', description: '要不要在独立分支上做。照用户的话填：他说要开分支填 true；他明说这次不用开分支、直接改，填 false。用户没说就不填（默认在独立分支上做）' },
    review: { type: 'boolean', description: '要不要独立复审。照用户的话填：他说要复审填 true；他明说这次不用复审填 false。用户没说就不填（按改动大小和风险定）。复审由系统在分支交回时自动排（新开一个只读对话），不用你另开' },
    reviewer: { ...str, description: '只在用户明确指定复审账号时填项目中的账号名（例如只读 Droid）。这会要求分支交回后由它复审，不能和执行账号相同' },
    review_of: { ...str, description: '只在要再复审一次时填：要复审的那个对话的 ID（领航派的、在独立分支上做、已经交回的）。填了就只开一个新对话只读复审它现在的版本，用户点名复审人时用 account 指定项目里的其他账号（含只读 Droid），别的字段（text 写一句为什么）照常校验但不派活。同一个版本正在复审或已经有了结论会被拒绝；平时复审由系统按规则自动排，不要用普通的 start_work 另开对话去复审' },
    target: { ...str, description: '交付目标：做完合进哪个分支。只照用户的话填：他说了合到哪（如 main、某个研究分支）就填那个分支名；没说就不填（按项目配置的默认集成分支或主线；项目检出的不是主线又没配置时，会让你先问用户）' },
    playbook: { ...str, description: '照哪套打法做（「打法」里的名字）：整套打法会跟在第一条消息后面。用户让你按某套打法做时填；这件活会改界面时填「' + UI_PLAYBOOK + '」（还在的话）。都不是就不填' },
  };
}

const ASK_QUESTIONS = { type: 'array', description: '要用户定的不止一件、每件都能在几个选项里挑时，拆成几道题，用户逐题点选；只有一件事就不填。', items: { type: 'object', properties: {
  question: { ...str, description: '这一件要用户定什么，一句话' }, header: { ...str, description: '这件事的几个字的名字，如「220 磁盘清理」' },
  options: { type: 'array', description: '两三个选项，你倾向的放第一个', items: { type: 'object', properties: { label: { ...str, description: '选项，几个字' }, description: { ...str, description: '选了会怎样，一句话' } }, required: ['label'] } },
  multiSelect: { type: 'boolean', description: '能不能多选' }, lean: { ...str, description: '这一件你的倾向和理由' },
}, required: ['question', 'options'] } };
/** ask_user in a task's session: a card. The run goes on; the user's answer comes back to the session as an event. */
export const TASK_ASK = tool('ask_user', '要用户定的事，出一张卡片问他：合并进主分支、改变他交代的范围、在几个产品方案里选、你拿不准的事。出了卡片不用停下：不依赖这个决定的事接着办；用户回了会作为新情况告诉你。同一件事不要问两遍。', {
  finish: { type: 'boolean', description: '本轮剩下的只有出卡等用户时填 true，省去总结。还有独立工作要做时不填' },
  question: { ...str, description: '要用户定什么，一两句话' }, lean: { ...str, description: '你的建议和理由；没有就留空' },
  title: { ...str, description: '这件事本身是什么：一句人话，不带命令、路径和代码，没看过这个对话的人也能懂。如「登录页的密码规则要在两种里选」' },
  conversation: { ...str, description: '这件事是哪个对话的就写它的 ID；它正等着批准一个操作或回答一道选择题时，卡片就是那个操作或那道题，用户在卡片上直接批或答' },
  rule: { ...str, description: '只在等批准的操作上填：用户要是说「这类以后你直接批」，该记下的那条规矩，一句话，范围写窄写具体；合并、推送、发布、部署、删除这类回不了头的事不写；拿不准就留空' },
  questions: ASK_QUESTIONS,
  push: { type: 'object', description: '只在这张卡片问的就是「某个对话已经提交在本地的改动，要不要推到远端主分支」时填：用户选了你指明的那个选项，就等于批准那一次推送，之后那个对话推这个提交时不用再问他一遍（只这一个提交、只一次，半小时内有效）。conversation 写那个对话的 ID，question 和 option 照 questions 里那道题和「推」的那个选项原样写。要推的是哪个提交由系统自己去读，不用你写。别的情况不要填', properties: {
    conversation: { ...str, description: '要推送的那个对话的 ID（这件任务里、直接在项目目录里做的对话）' }, question: { ...str, description: 'questions 里问要不要推的那道题，原样' }, option: { ...str, description: '那道题里表示「推」的选项，原样' },
  }, required: ['conversation', 'question', 'option'] },
}, ['question']);
/** In a task's run on the user's words: a card of the task's session the user settled by those words, closed. */
export const CLOSE_CARD = tool('close_card', '用户在这件任务里说的话定了你出的一张卡片问的事（或者说不用定了）：关掉那张卡片，写清他怎么定的；之后照他说的办。他没说到的卡片别关。', {
  card: { ...str, description: '卡片 ID（「这件任务里还在等用户回的卡片」里的）' }, how: { ...str, description: '用户怎么定的，一句话，照他的意思写' },
}, ['card', 'how']);
/** A card's questions, when ask_user split what it hands over into some. */
export const asking = (questions: readonly LeadQuestion[]): { questions?: readonly LeadQuestion[] } => questions.length ? { questions } : {};
/** The questions ask_user wrote: each with something to ask and options to pick from; the rest is dropped. */
export const askedQuestions = (value: unknown): LeadQuestion[] => questionsFrom(value).map((question, index) => {
  const said = text(entries(value)[index]?.lean).trim();
  // The model sometimes marks the option it would pick in the option's own words (「推送到 main（建议）」) instead of `lean`:
  // read as its view of that question. The option goes first, as every advised one does, and the mark comes off its label
  // (both Apps tag the first option of a question with a view), so it is never taken for part of the answer.
  const given = question.options.filter(option => option.label.trim());
  const marked = given.find(option => ADVISED_MARK.test(option.label));
  const options = (marked ? [marked, ...given.filter(option => option !== marked)] : given).map(option => ({ ...option, label: unmarked(option.label) })).filter(option => option.label);
  const lean = said || (marked ? marked.description.trim() || '我会选「' + unmarked(marked.label) + '」' : '');
  return { ...question, options, ...(lean ? { lean } : {}) };
}).filter(question => question.question.trim() && question.options.length);
/** 「（建议）」「(推荐)」 and the like, written into an option's label to say it is the one advised. */
const ADVISED_MARK = /\s*[（(]\s*(?:我的)?(?:建议|推荐)\s*[）)]\s*/;
/** Whether an option's label carries that mark (a card an older version wrote keeps it). */
export const advisedMark = (label: string): boolean => ADVISED_MARK.test(label);
/** An option's label (or an answer made of one) without that mark. */
export const unmarked = (label: string): string => label.replace(new RegExp(ADVISED_MARK.source, 'g'), ' ').replace(/\s+/g, ' ').trim();
export const reason = { reason: { ...str, description: '一句话理由' } };

