/** The App's interface text in English, by where it is shown. The shape every language gives. */
export const en = {
  shell: {
    settings: "Settings",
    interaction: "Interaction",
    workbench: "Workbench",
    /** Read after a step that is shown, not opened (pairing's steps). */
    currentStep: (label: string) => `${label}, current step`,
    shownPage: "The page shown",
  },
  settings: {
    /** Beside the way out of Settings, and Settings' header path. */
    title: "Settings",
    close: "Close Settings",
    thisApp: "This App",
    thisDevice: "This App · This device",
    savedConnections: "Settings · Saved connections",
    navNote: "App settings apply to this device.",
    pages: { overview: "Overview", preferences: "App preferences", hosts: "Hosts" },
    /** The header's path to each page. */
    paths: { overview: "Settings", preferences: "Settings / App preferences", hosts: "Settings / Hosts" },
    host: {
      caption: "Selected Host",
      pages: { overview: "Overview", configuration: "Configuration", connection: "Connection", access: "Devices & access" },
      note: "These pages manage this Host only.",
      back: "Back to Hosts",
      context: "Hosts",
      path: (name: string, page: string | null) => `Settings / Hosts / ${name}${page === null ? "" : ` / ${page}`}`,
      subtitle: (name: string) => `${name} · Host management`,
      problemCaption: "Management target",
      problemTitle: (name: string) => `Couldn't manage ${name} from Settings`,
      problemNothing: "Nothing below is read from it until it is chosen.",
      tryAgain: "Try again",
    },
    overview: {
      lead: "Manage this App and the Hosts it connects to.",
      thisApp: "This App",
      openPreferences: "Open App preferences",
      preferencesTitle: "App preferences",
      preferencesDetail: "Appearance and language on this device.",
      openHosts: "Open Hosts",
      hosts: "Hosts",
      hostsSaved: (count: number) => `Hosts · ${count} saved`,
      hostsDetail: "Connect, pair and manage a specific Host.",
      version: (version: string | null) => `Version ${version ?? "unknown"}`,
      versionDetail: "Updates come from where the App was installed.",
      firstUse: "First use & connection",
      getStarted: "Get started",
      setUp: "Set up a device",
      setUpDetail: "Install guidance, connect or pair again. Saved Hosts stay saved.",
    },
  },
  preferences: {
    title: "App preferences",
    lead: "Appearance and language on this device.",
    group: "Appearance & language",
    appearance: "Appearance",
    dark: "Dark",
    language: "Language",
    /** What the row says of the language shown, and of saving it. */
    languageDetail: {
      saved: (language: string) => `Currently using ${language}`,
      saving: (language: string) => `Currently using ${language} · Saving`,
      checking: (language: string) => `Currently using ${language} · Checking it was saved`,
      failed: () => "Display changed · Not saved",
      unknown: (language: string) => `Currently using ${language} · Not confirmed saved`,
    },
    note: {
      saved: () => "Changes apply on this device. The language preference is saved.",
      saving: () => "Changes apply on this device. Saving the language preference.",
      checking: () => "Changes apply on this device. Checking the language preference was saved.",
      failed: (language: string) => `The language preference wasn't saved. The App still shows ${language}; open Language to save it again.`,
      unknown: () => "The language preference isn't confirmed saved yet; open Language to keep checking.",
    },
  },
  language: {
    title: "Language",
    lead: "App language on this device.",
    back: "Back to App preferences",
    system: "System",
    /** The System choice's resolved language: chosen, as shown now; otherwise, as it would be. */
    systemChosen: (language: string) => `Currently using ${language}`,
    systemOther: (language: string) => `System language: ${language}`,
    saved: { title: "Saved on this device", lines: (display: string, saved: string) => [`Display: ${display}`, `Saved preference: ${saved}`] },
    saving: { title: "Saving language preference", lines: (display: string, saved: string) => [`Display: ${display}`, `Previous saved choice: ${saved}. Saving is not yet confirmed.`] },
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
    done: "Done",
  },
};

export type Messages = typeof en;
