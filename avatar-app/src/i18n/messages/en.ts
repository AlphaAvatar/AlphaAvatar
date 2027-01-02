import { access } from "./access/en";
import { remote } from "./access/remote/en";
import { add } from "./add/en";
import { avatar } from "./host/avatar/en";
import { editing, first, keys, restart, signIn } from "./host/setup/en";
import { guided } from "./host/setup/guided/en";
import { connection, host, saveMode, stopping } from "./host/en";
import { hostWindow } from "./window/en";

/** The App's interface text in English, by where it is shown. The shape every language gives.
 * A function's own text (a Host's pages, Access, adding a Host, the Host window) is in its folder. */
/** Names joined as a sentence lists them. */
const listed = (names: readonly string[]): string => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

export const en = {
  access,
  remote,
  add,
  host,
  avatar,
  editing,
  first,
  guided,
  keys,
  restart,
  signIn,
  connection,
  stopping,
  saveMode,
  hostWindow,
  shell: {
    settings: "Settings",
    interaction: "Interaction",
    workbench: "Workbench",
    /** Read after a step that is shown, not opened (pairing's steps). */
    currentStep: (label: string) => `${label}, current step`,
    shownPage: "The page shown",
    /** Said of a crumb of Settings' path. */
    up: "Goes up to this page",
    /** The section menu (a tablet, a phone): its button's hint, its current page, closing it. */
    sectionMenu: (scope: string) => `Shows the pages of ${scope}`,
    current: "Current",
    closeMenu: "Close the menu",
    /** The section menu's name when no page listed is the one shown. */
    pages: "Pages",
  },
  /** Words a control shows of its own: a switch's state. */
  controls: {
    on: "On",
    off: "Off",
    working: "Working…",
    /** The shared picker: a field's value chosen in a panel over the page. */
    picker: {
      cancel: "Cancel",
      dismiss: "Close the list",
      search: "Search",
      noMatches: (query: string) => `Nothing matches “${query}”.`,
      clearSearch: "Clear search",
      loading: "Reading the list…",
      failed: "The list couldn’t be read. Your choice is kept.",
      readAgain: "Read again",
      use: "Use this value",
      required: "Enter a value.",
      unavailable: (value: string) => `“${value}” is no longer available. Choose again.`,
      chooseAgain: "Choose again",
      unavailableOption: "Unavailable",
      details: "Show details",
      hideDetails: "Hide details",
    },
  },
  settings: {
    /** Settings itself: its overview's title, the first crumb of every path. */
    title: "Settings",
    /** Leaving Settings for the App, where it was opened from. */
    backToApp: "Back to app",
    thisApp: "This App",
    thisDevice: "This App · This device",
    savedConnections: "Saved on this device",
    pages: { overview: "Overview", preferences: "Preferences", hosts: "Hosts" },
    /** Settings itself (Figma S00): its pages, and adding a Host. Updates come with their page. */
    overview: {
      lead: "Preferences for this device, and access to your Hosts.",
      preferencesDetail: "Appearance and language.",
      hostsDetail: "Choose a Host to manage. This does not switch execution for the App.",
      appAndHosts: "App and Hosts",
      getStarted: "Get started",
      connect: "Connect another device",
      connectDetail: "Use an invitation or connect manually.",
      setUp: "Set up a Host",
      setUpDetail: "Get AlphaAvatar and choose an installation method.",
    },
  },
  /** The Hosts saved on this device (Figma C04, H00), and a Host page without its Host. */
  hosts: {
    title: "Your Hosts",
    lead: "Local and remote Hosts can stay connected together. Open a Host to manage it.",
    thisComputer: "This computer",
    remote: "Remote",
    footnote: "Each Host has its own connection and access. Managing one does not change other connections or your conversation’s execution source.",
    add: "Add Host",
    empty: {
      title: "Add your first Host",
      lead: "Connect this App to a Host to manage it here.",
      caption: "Your Hosts",
      none: "No saved Hosts",
      source: "This App",
      ways: "Scan an invitation, open a link or add a Host address. On a supported desktop, AlphaAvatar also finds this computer’s Host automatically.",
      details: "Connection details",
      install: "Installation help",
    },
    /** The saved Hosts not read yet, or not readable (the same words wherever it is said). */
    saved: "Saved Hosts",
    loading: "Loading",
    loadingTitle: "Loading saved Hosts",
    unreadable: "Couldn't read the saved Hosts",
    storage: {
      unavailable: "This browser or device cannot keep saved Hosts safely here.",
      read_failed: "Storage on this device could not be read.",
      write_failed: "Storage on this device could not be written.",
      corrupt: "What is stored cannot be read.",
    },
    nothingChanged: "Nothing was changed on any Host.",
    /** A Host page whose Host is not among them, or whose saved Hosts are unreadable. */
    unknown: "Unknown",
    unknownLine: "Whether this Host is saved here is unknown: nothing was removed, here or on the Host.",
    missing: "This Host is not saved here",
    notFound: "Not found",
    notFoundLine: "It was forgotten on this device, or it was never saved here.",
  },
  preferences: {
    title: "Preferences",
    lead: "Appearance, language and accessibility on this device.",
    group: "Appearance & language",
    appearance: "Appearance",
    dark: "Dark",
    language: "Language",
    /** What the row says of the language shown, and of saving it (`system`: System is chosen). */
    languageDetail: {
      saved: (language: string, system: boolean) => (system ? `Currently using ${language}` : `Currently using ${language} · Saved`),
      saving: (language: string) => `Currently using ${language} · Saving`,
      checking: (language: string) => `Currently using ${language} · Checking it was saved`,
      failed: () => "Display changed · Not saved",
      unknown: (language: string) => `Currently using ${language} · Not confirmed saved`,
    },
    /** Accessibility (Figma Group / Accessibility 5702:97910): the App's own reductions. */
    accessibility: "Accessibility",
    reduceMotion: "Reduce motion",
    reduceMotionDetail: "Replace movement with short fades.",
    reduceTransparency: "Reduce transparency",
    reduceTransparencyDetail: "Use opaque surfaces without blur.",
    /** Where the system's own setting already reduces it, whatever the App's. */
    /** Appended to a switch's note when the system's own setting is on (the App cannot undo it). */
    systemMotion: "Already on in system settings. Turning this off in the App won’t override the system.",
    systemTransparency: "Already on in system settings. The system still requires opaque backgrounds when the App switch is off.",
    withSystem: (detail: string, system: string) => `${detail} ${system}`,
    /** Under the groups: how saving stands, naming the changes it is about (`what`, a list). */
    note: {
      saved: (_names: readonly string[]): string => "Changes apply on this device. Save status is shown with each change.",
      saving: (names: readonly string[]) => `Your change to ${listed(names)} applies now. Saving it is not yet confirmed.`,
      checking: (names: readonly string[]) => `Checking that your change to ${listed(names)} was saved.`,
      failed: (names: readonly string[]) => `${listed(names)} ${names.length > 1 ? "weren’t" : "wasn’t"} saved. ${names.length > 1 ? "Your choices still apply" : "Your choice still applies"} here.`,
      unknown: (names: readonly string[]) =>
        `We can’t confirm whether ${listed(names)} ${names.length > 1 ? "were" : "was"} saved. ${names.length > 1 ? "Your choices still apply" : "Your choice still applies"} here.`,
    },
    /** The store could not be read: nothing is known saved. */
    notRead: "Saved preferences couldn't be read on this device: what is shown may not be saved.",
    saveAgain: "Save again",
    keepChecking: "Keep checking",
  },
  /** The primary sections, their places kept for the batches that fill them. */
  interaction: {
    title: "Interaction",
    subtitle: "This device",
    connect: "Connect a Host",
    lead: "Conversations with your Avatar will take place here.",
    noteTitle: "Not tied to Settings",
    note: "Choosing a Host in Settings chooses what Settings manages, not where conversations run.",
    sessions: "Sessions",
    notYet: "Not available in this App yet",
    noSessions: "This App does not start sessions or media: nothing here is a session.",
    hosts: "Hosts",
    noHost: "No Host connected",
    connectFirst: "Connect this App to a Host first.",
  },
  workbench: {
    title: "Workbench",
    subtitle: "This device",
    lead: "Tasks and their runs will be followed here.",
    tasks: "Tasks",
    notYet: "Not available in this App yet",
    noTasks: "This App does not read tasks or runs, so none are shown.",
  },
  language: {
    title: "Language",
    lead: "App language on this device.",
    system: "System",
    /** The System choice's resolved language: chosen, as shown now; otherwise, as it would be. */
    systemChosen: (language: string) => `Currently using ${language}`,
    systemOther: (language: string) => `System language: ${language}`,
    /** Saving's state: the language shown, the one last saved, whether System is being saved. */
    saved: { title: "Saved on this device", lines: (display: string, saved: string) => [`Display: ${display}`, `Saved preference: ${saved}`] },
    saving: {
      title: "Saving language preference",
      lines: (display: string, saved: string, system: boolean) =>
        system ? [`Display: ${display}, following this device.`, "The new choice has not been confirmed saved."] : [`Display: ${display}`, `Previous saved choice: ${saved}. Saving is not yet confirmed.`],
    },
    checking: { title: "Checking the preference was saved", lines: (display: string, saved: string) => [`Display: ${display}`, `Last confirmed saved: ${saved}.`] },
    failed: {
      title: "Language preference not saved",
      lines: (display: string, saved: string) => [
        `The App still shows ${display}. The saved preference is still ${saved}. You can save it again. Connections and work under way are not affected.`,
      ],
      action: "Save again",
    },
    unknown: {
      title: "Not yet confirmed saved",
      lines: (display: string, saved: string) => [
        `The App still shows ${display}. The last confirmed saved choice is ${saved}; this save is not yet confirmed. Keep checking: there is no need to choose again. Connections, entered text and requests under way are kept.`,
      ],
      action: "Keep checking",
    },
    note: "This changes menus and messages in this App. Your Avatar and other devices keep their language settings.",
    /** No saved choice known: the store could not be read. */
    notKnown: "not known",
    done: "Done",
  },
};

export type Messages = typeof en;
