import { access } from "./access/zh-Hans";
import { remote } from "./access/remote/zh-Hans";
import { add } from "./add/zh-Hans";
import { avatar } from "./host/avatar/zh-Hans";
import { editing } from "./host/setup/zh-Hans";
import type { Messages } from "./en";
import { connection, host, saveMode } from "./host/zh-Hans";
import { hostWindow } from "./window/zh-Hans";

/** The App's interface text in Simplified Chinese (Figma S01–S07's, where they give it). */
/** Names, each in quotes, joined as a sentence lists them. */
const quoted = (names: readonly string[]): string => {
  const marked = names.map((name) => `“${name}”`);
  return marked.length <= 1 ? marked.join("") : `${marked.slice(0, -1).join("、")}和${marked[marked.length - 1]}`;
};

export const zhHans: Messages = {
  access,
  remote,
  add,
  host,
  avatar,
  editing,
  connection,
  saveMode,
  hostWindow,
  shell: {
    settings: "设置",
    // Interaction and Workbench keep their names: the confirmed designs give no Chinese ones yet.
    interaction: "Interaction",
    workbench: "Workbench",
    currentStep: (label) => `${label}，当前步骤`,
    shownPage: "当前页面",
    up: "返回到这一页",
    sectionMenu: (scope) => `显示${scope}的各个页面`,
    current: "当前",
    closeMenu: "关闭菜单",
    pages: "页面",
  },
  controls: { on: "开", off: "关" },
  settings: {
    title: "设置",
    backToApp: "返回 App",
    thisApp: "此 App",
    thisDevice: "仅限此设备",
    savedConnections: "已保存在此设备",
    // Hosts keeps its Latin name, as the confirmed Chinese specimen (4987:24740) gives it.
    pages: { overview: "总览", preferences: "偏好设置", hosts: "Hosts" },
    overview: {
      lead: "此设备上的偏好，以及你可以访问的 Host。",
      preferencesDetail: "外观和语言。",
      hostsDetail: "选择要管理的 Host。这不会切换 App 的执行来源。",
      appAndHosts: "App 与 Host",
      getStarted: "开始使用",
      connect: "连接另一台设备",
      connectDetail: "使用邀请，或手动连接。",
      setUp: "设置一台 Host",
      setUpDetail: "获取 AlphaAvatar，并选择安装方式。",
    },
  },
  hosts: {
    title: "你的 Host",
    lead: "本地和远程 Host 可以同时保持连接。打开一台 Host 即可管理它。",
    thisComputer: "这台电脑",
    remote: "远程",
    footnote: "每台 Host 都有各自的连接和访问权限。管理其中一台不会改变其他连接，也不会改变对话的执行来源。",
    add: "添加 Host",
    empty: {
      title: "添加你的第一台 Host",
      lead: "将此 App 连接到 Host，即可在这里管理它。",
      caption: "你的 Host",
      none: "没有已保存的 Host",
      source: "此 App",
      ways: "扫描邀请、打开链接或添加 Host 地址。在支持的桌面设备上，AlphaAvatar 也会自动找到这台电脑上的 Host。",
      details: "连接详情",
      install: "安装帮助",
    },
    saved: "已保存的 Host",
    loading: "正在读取",
    loadingTitle: "正在读取已保存的 Host",
    unreadable: "无法读取已保存的 Host",
    storage: {
      unavailable: "此浏览器或设备无法在这里安全地保存 Host。",
      read_failed: "无法读取此设备上的存储。",
      write_failed: "无法写入此设备上的存储。",
      corrupt: "已存储的内容无法读取。",
    },
    nothingChanged: "任何 Host 上都没有发生更改。",
    unknown: "未知",
    unknownLine: "无法确定此 Host 是否保存在这里：这里和 Host 上都没有删除任何内容。",
    missing: "此 Host 未保存在这里",
    notFound: "未找到",
    notFoundLine: "它已在此设备上被忘记，或者从未保存在这里。",
  },
  preferences: {
    title: "偏好设置",
    lead: "此设备上的外观、语言和辅助功能。",
    group: "外观与语言",
    appearance: "外观",
    dark: "深色",
    language: "语言",
    languageDetail: {
      saved: (language, system) => (system ? `当前显示：${language}` : `当前显示：${language} · 已保存`),
      saving: () => "界面已切换 · 正在保存",
      checking: (language) => `当前显示：${language} · 正在确认是否已保存`,
      failed: () => "界面已切换 · 保存失败",
      unknown: () => "界面已切换 · 保存未确认",
    },
    accessibility: "辅助功能",
    reduceMotion: "减少动态效果",
    reduceMotionDetail: "使用短暂的淡入淡出。",
    reduceTransparency: "降低透明度",
    reduceTransparencyDetail: "使用不透明背景。",
    systemMotion: "系统设置已开启。关闭 App 开关后，仍会减少动态效果。",
    systemTransparency: "系统设置已开启。关闭 App 开关后，仍会降低透明度。",
    withSystem: (detail, system) => `${detail}${system}`,
    note: {
      saved: () => "更改仅应用于本机，每次更改都会显示保存状态。",
      saving: (names) => `对${quoted(names)}的更改已生效，正在保存，你可以继续使用 App。`,
      checking: (names) => `正在确认对${quoted(names)}的更改是否已保存。`,
      failed: (names) => `${quoted(names)}未保存。本次选择仍在 App 内生效。`,
      unknown: (names) => `暂时无法确认${quoted(names)}是否已保存。本次选择仍在 App 内生效。`,
    },
    notRead: "无法读取本机已保存的偏好设置，当前显示的内容可能尚未保存。",
    saveAgain: "重新保存",
    keepChecking: "继续检查",
  },
  interaction: {
    title: "Interaction",
    subtitle: "此设备",
    connect: "连接 Host",
    lead: "与 Avatar 的对话将在这里进行。",
    noteTitle: "与设置无关",
    note: "在设置中选择 Host，选择的是设置管理的对象，而不是对话运行的位置。",
    sessions: "会话",
    notYet: "此 App 暂不支持",
    noSessions: "此 App 不会启动会话或媒体：这里没有任何会话。",
    hosts: "Hosts",
    noHost: "尚未连接 Host",
    connectFirst: "请先将此 App 连接到 Host。",
  },
  workbench: {
    title: "Workbench",
    subtitle: "此设备",
    lead: "任务及其运行将在这里跟踪。",
    tasks: "任务",
    notYet: "此 App 暂不支持",
    noTasks: "此 App 不读取任务或运行，因此这里不显示任何内容。",
  },
  language: {
    title: "语言",
    lead: "此设备上的 App 界面语言。",
    system: "跟随系统",
    systemChosen: (language) => `当前显示：${language}`,
    systemOther: (language) => `跟随系统时使用 ${language}`,
    saved: { title: "已保存到此设备", lines: (display, saved) => [`当前显示：${display}`, `已保存的偏好：${saved}`] },
    saving: { title: "正在保存语言偏好", lines: (display, saved) => [`界面已切换为${display}。`, `上次确认保存：${saved}。`] },
    checking: { title: "正在检查保存结果", lines: (display) => [`界面仍使用${display}。正在确认刚才的保存结果，没有重新提交偏好。`] },
    failed: {
      title: "语言偏好未保存",
      lines: (display, saved) => [`界面仍使用${display}。已确认保存的偏好仍为${saved}。你可以重试保存，连接和正在进行的操作不会受影响。`],
      action: "重试保存",
    },
    unknown: {
      title: "尚未确认是否保存",
      lines: (display, saved) => [`界面仍使用${display}。上次确认保存的是${saved}，本次保存结果尚未确认。继续检查即可，无需重新选择语言；连接、输入和正在处理的请求会保留。`],
      action: "继续检查",
    },
    note: "仅更改此 App 的菜单和提示。不会改变 Avatar 对话、远程 Host 或其他设备的语言。",
    notKnown: "未知",
    done: "完成",
  },
};
