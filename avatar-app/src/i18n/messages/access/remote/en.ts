/** A Host's remote access (Figma Access — Remote access, RA00–RA08, RA10, RA13–RA15), in English. */
export const remote = {
  page: "Remote access",
  entryDetail: (host: string) => `Reach ${host} from outside its network`,
  lead: (host: string) => `Allow paired devices to try connecting to ${host} outside this network.`,
  stale: (host: string, at: string) => `Couldn't read ${host} just now. Shown as last confirmed at ${at}: not confirmed now.`,
  unreadable: (host: string, problem: string | null) => `Couldn't read ${host}'s remote access${problem === null ? "" : ` (${problem})`}.`,
  reading: "Reading…",
  tryAgain: "Try again",
  /** The setting, as the Host confirmed it (RA00, RA03, RA14). */
  setting: {
    caption: "Remote access",
    long: "Remote access setting",
    on: "On",
    off: "Off",
    confirmed: (host: string, when: string) => `Confirmed by ${host} · ${when}`,
    onConfirmed: (host: string) => `On · Confirmed by ${host}`,
    offConfirmed: (host: string) => `Off · Confirmed by ${host}`,
    hostSetting: (when: string) => `Host setting · ${when}`,
    /** Read before, not since (the Host not answering now). */
    lastConfirmed: (host: string, when: string) => `Last confirmed by ${host} ${when} · not confirmed now`,
  },
  /** Why turning it on or off is not offered now. */
  staleAction: (host: string) => `${host}'s setting isn't confirmed now: it can be changed once it is read again.`,
  local: { title: "Local access stays available", line: "Enabling remote access does not confirm that a connection will work." },
  enable: "Enable remote access",
  /** RA01. */
  enableDialog: {
    title: "Enable remote access?",
    lead: (host: string) => `${host} will allow direct remote connections. We will check whether this network supports them.`,
    method: "Connection method",
    methodValue: "Direct to this Host",
    methodLine: "No intermediary service",
    transport: "Transport",
    transportValue: "Protected direct connection",
    transportLine: "Host identity and device authorization are verified separately",
    note: (host: string) => `Keep ${host} online. If direct access cannot work here, use this computer or the local network. No router or certificate setup is required in this flow.`,
    cancel: "Cancel",
    confirm: "Enable & check",
  },
  /** RA02. */
  checking: {
    title: "Checking remote access",
    lead: "Remote access is on. An external connection has not been verified yet.",
    inProgress: "In progress",
    external: "External connection",
    trying: "Trying a direct connection from this device",
    pending: "Pending",
    notYet: "Not verified yet",
    note: "You can leave this page. The Host can enable remote access before a connection has been verified.",
    action: "Check connection",
    busy: "Checking…",
  },
  /** RA03. */
  verified: {
    title: "Remote connection verified",
    lead: (host: string) => `This device reached ${host} directly. This result applies to the device, network and time shown.`,
    last: "Last external verification",
    value: (device: string, network: string, when: string) => `${device} · ${network} · ${when}`,
    by: (when: string) => `Verified by this device · ${when}`,
    note: (host: string) => `If your network changes, check the connection again. ${host} stays saved.`,
    turnOff: "Turn off",
    details: "Connection details",
  },
  /** RA04. */
  failed: {
    title: "Cannot connect remotely now",
    lead: (host: string) => `This device could not reach ${host} directly on this network.`,
    tag: "Failed",
    value: "No direct connection available",
    note: (host: string) => `Check that ${host} is online. Try again later, or use the Host computer or local network. Your saved access is retained.`,
    again: "Check again",
    details: "Failure details",
  },
  /** RA05. */
  notResponding: {
    title: "Host is not responding",
    lead: (host: string) => `${host} is not responding. Remote availability cannot be confirmed.`,
    last: "Last remote state",
    verifiedAgo: (device: string, when: string) => `${device} verified access · ${when}`,
    history: "History only · Current remote connection unknown",
    none: "No remote state checked yet",
    note: (host: string) => `Wake or reconnect ${host}. An authorized device that can reach it can inspect remote access. Pairing does not need to be repeated.`,
  },
  /** RA06. */
  turnOffDialog: {
    title: "Turn off remote access?",
    lead: (host: string) => `Devices using this remote route may lose their connection to ${host}.`,
    using: "You are using the remote route",
    usingLine: "This management connection may close before the result arrives. Local-network access and authorized devices are retained.",
    restore: (host: string) => `To restore access, enable remote access from a device that can reach ${host} locally or through another available management route.`,
    keep: "Keep enabled",
    confirm: "Turn off",
  },
  /** RA07, and reading the change back. */
  unknown: {
    title: "Remote-access result unknown",
    lead: (host: string) => `The route closed before ${host} confirmed the change.`,
    tag: "Unknown",
    value: (part: string, on: boolean) => `Do not assume ${part} is ${on ? "on" : "off"}`,
    note: "Check the Host through an available route. If none is available, use a local authorized device.",
    action: "Check original change",
    busy: "Reading the change…",
    reading: (host: string) => `Read the same change on ${host}. No new request is sent. Only a confirmed Host response establishes the setting.`,
    unread: (host: string) => `${host} couldn't be reached to read it. The change is still kept, and nothing was sent again.`,
    notApplied: (host: string) => `${host} never applied that change, and nothing was sent again. Change it again if you still want to.`,
    untold: (host: string) => `Whether ${host} applied that change can't be told any more. Its setting now is shown.`,
  },
  /** RA08. */
  off: {
    title: "Remote access is off",
    lead: (host: string) => `${host} confirmed remote access is off.`,
    note: "Paired devices and local-network access remain. Enable remote access again from an authorized device with a working management route.",
  },
  /** RA10. */
  permission: {
    title: "Remote-access permission required",
    lead: (host: string) => `This device cannot change ${host}’s remote-access settings.`,
    note: "Ask an authorized device with remote-access management permission. You can continue using your granted capabilities.",
  },
  /** RA13. */
  cannotConfirm: {
    title: "Cannot confirm remote access",
    lead: "We cannot tell whether a direct connection is available now.",
    current: "Current connection",
    unknown: "Unknown",
    noFresh: "No fresh external response",
    lastChecked: (when: string) => `Last checked on this device · ${when}`,
    never: "Not checked from outside on this device yet",
    note: "Remote access may still be on. Your saved Host identity and permissions remain. Keep checking or use the Host computer or local network.",
    again: "Check again",
  },
  /** RA14. */
  facts: {
    title: "Connection facts",
    lead: "See when remote access was last checked and whether this device is connected now.",
    current: "Current connection",
    identity: "Saved Host identity",
    identityLine: "This Host is still saved on this device.",
    note: (host: string) => `${host} stays saved if its address changes. Check the connection again to reconnect.`,
    previous: "Back",
    check: "Check connection",
    connected: (route: string, network: string) => `Connected · ${route} · ${network}`,
    notConnected: "Not connected now",
    routes: { local: "This device", lan: "Local network", remote: "Direct internet connection", relay: "Through the relay" },
    results: "This check",
    reached: (route: string) => `Reached · ${route}`,
    missed: (route: string, problem: string | null) => `Not reached · ${route}${problem === null ? "" : ` (${problem})`}`,
  },
  /** RA15. */
  changing: {
    title: "Changing remote access",
    lead: (host: string) => `The request was sent to ${host}. Its setting has not been confirmed yet.`,
    waiting: "Waiting for the Host",
    checking: "Checking your change",
    notConfirmed: "The change isn’t confirmed yet.",
    note: "You don’t need to send this change again. The connection will be checked separately.",
    action: "Check status",
  },
  /** RA00, paired view-only. */
  viewOnly: {
    tag: "View only",
    only: (host: string) => `${host} · Only a device that manages other devices can change this setting.`,
    off: "Remote access is off",
    on: "Remote access is on",
    line: (host: string) => `${host} confirmed this setting. You can still connect on the local network.`,
  },
  networks: { cellular: "Cellular", wifi: "Wi-Fi", wired: "Wired network", none: "Offline", unknown: "Network not told" },
  /** Why a check proves nothing of a connection from outside, or could not be made. */
  notOutside: "Checked on Wi-Fi or a wired network, which may be the Host's own: this does not show a connection from outside. Check again on cellular.",
  notHere: "A browser can't check a direct connection: it trusts no Host's own certificate. Check from the App on iPhone.",
  noRoutes: (host: string) => `${host} publishes no route from outside yet.`,
  networkChanged: "The network changed during the check, so nothing was kept. Check again.",
  storage: "What this device found couldn't be kept here.",
  /** What the Host says of its own network (its status), never that a route reaches it. */
  hostNetwork: {
    caption: "Host's network",
    states: {
      off: "Remote access is off",
      checking: "Reading its network…",
      candidate: "Routes published · not verified from outside",
      unavailable: "No route from outside",
      unknown: "Can't tell now",
    },
    reasons: {
      cgnat: "Its router is behind the carrier's NAT (CGNAT): no address of its own on the Internet",
      double_nat: "Its router is behind another router (double NAT)",
      gateway_unsupported: "Its router doesn't answer PCP, NAT-PMP or UPnP",
      mapping_refused: "Its router refused the port mapping",
      no_network: "It isn't on a network",
      listener_unavailable: "It couldn't open its connection port",
      address_unknown: "Its outside address couldn't be read",
    },
    routes: (routes: string) => `Routes: ${routes}`,
    /** When the Host itself read its network (its status says so). */
    readAt: (when: string) => `Read by the Host · ${when}`,
    /** When this device last had the Host's status, as it is not now. */
    received: (host: string, when: string) => `Last answered by ${host} ${when} · not current`,
  },
  /** This device's own results from outside, success and failure apart (RA05, RA14). */
  history: {
    reached: "Last verified from outside",
    failed: "Last failed check from outside",
    failedValue: (device: string, network: string, when: string) => `${device} · ${network} · ${when} · no route reached`,
    none: "None on this device",
  },
  /** How devices reach the Host, each route with its source: the Host's settings keep some open
   * whatever remote access is (a public IP, an EIP, a name); remote access opens the others. */
  entries: {
    caption: (host: string) => `How devices reach ${host}`,
    sources: { asked: "Named for an invitation", configured: "Set on the Host", automatic: "Published by remote access", relay: "Relay service, end to end encrypted" },
    reach: { public: "public address", named: "name", private: "local network", cgnat: "carrier's network", loopback: "this computer" },
    line: (address: string, source: string, reach: string) => `${address} · ${source} · ${reach}`,
    stays: (host: string) => `${host}'s settings keep the routes set on it open, whatever remote access is.`,
    offOpen: (host: string) => `Remote access is off, but ${host}'s settings keep a route from outside open: turning remote access off does not close it.`,
    turnOffKeeps: (host: string, routes: string) => `${host}'s settings keep ${routes} open: turning remote access off does not close it, and this computer's own management stays as it is.`,
  },
  /** The ways in besides from outside: devices on the Host's network, and the relay. Each is
   * its own switch of the same setting, changed and read back as one. */
  parts: {
    caption: "Other ways in",
    names: { nearby: "access on this network", outside: "remote access", relay: "the relay" },
    on: "On",
    off: "Off",
    turnOn: "Turn on",
    turnOff: "Turn off",
    /** On, how it stands not read yet. */
    notKnown: "On · not known yet",
    /** The setting itself never read: whether the part is on is not known either. */
    settingUnknown: "Not known",
    notRead: (host: string) => `${host} hasn't answered this page yet.`,
    /** Read before and not since: as it was, never as it is now. */
    lastRead: (title: string) => `As last read · ${title}`,
    /** The Host's own time for what a card says (its clock), and when this device had it. */
    since: (when: string) => `Since ${when}, by the Host's clock`,
    readNow: (when: string) => `Read by this device · ${when}`,
    outside: {
      label: "From outside its network",
      note: "A route published is a candidate: only a device on another network can verify it.",
      route: (route: string) => `Route: ${route}`,
    },
    nearby: {
      label: "Devices on this network",
      note: "Devices on the same network can find this Host. Finding it grants nothing: a device still pairs with the Host's code and your approval.",
      announced: (name: string) => `On · announced as "${name}"`,
      unannounced: "On · not announced",
      reasons: {
        no_responder: "This system has no announcement service (on Linux, Avahi): devices on this network can still connect by an invitation.",
        responder_failed: "The announcement stopped: it is tried again.",
      },
      unavailable: "On · its network entry could not listen",
    },
    relay: {
      label: "Encrypted relay",
      note: "Used only when no direct route works. The connection stays encrypted end to end with the Host's own key: the relay service sees who connects and how much, never the content.",
      states: { off: "Off", unconfigured: "On · no relay service is set on this Host", linking: "On · linking to the relay…", linked: "On · linked", unavailable: "On · its network entry could not listen" },
      service: (url: string) => `Relay service: ${url}`,
      problem: (problem: string) => `Last problem: ${problem}`,
      published: (when: string) => `Its route document is with the relay · ${when}`,
      publishing: "Giving its route document to the relay…",
      publishProblem: (problem: string) => `Its route document couldn't be given to the relay (${problem}): devices can't find new routes there until it is. It is tried again.`,
      setup: "A relay service is deployed and set on the Host by whoever runs it (see the Host guide, host relay). Devices on this network do not need one.",
    },
  },
  partDialog: {
    cancel: "Cancel",
    outsideOn: {
      title: "Allow devices outside this network?",
      lead: (host: string) => `${host} will listen on its network entry and ask its router to let paired devices in from outside.`,
      line: "Whether any network lets a connection in can't be promised: only a device on another network can verify a route.",
      confirm: "Allow",
    },
    outsideOff: {
      title: "Stop access from outside?",
      lead: (host: string) => `${host} removes the mappings it asked for and stops publishing routes from outside.`,
      line: "Routes the Host's settings keep open (its address set as a public IP or EIP) stay open.",
      confirm: "Stop",
    },
    nearbyOn: {
      title: "Allow devices on this network?",
      lead: (host: string) => `${host} will listen on this network and announce itself, so that nearby devices can find it.`,
      line: "A device that finds it still pairs with the Host's code and your approval: being found grants nothing.",
      confirm: "Allow",
    },
    nearbyOff: {
      title: "Stop devices on this network?",
      lead: (host: string) => `${host} stops announcing itself and closes the entry it opened for this network, unless another way in needs it.`,
      line: "Paired devices keep their access: they reach the Host by its other routes.",
      confirm: "Stop",
    },
    relayOn: {
      title: "Use the encrypted relay?",
      lead: (host: string) => `${host} links to the relay service set on it, so that paired devices can reach it when no direct route works.`,
      line: "Encrypted end to end with the Host's own key: the relay sees who connects and how much, never the content.",
      confirm: "Use the relay",
    },
    relayOff: {
      title: "Stop using the relay?",
      lead: (host: string) => `${host} unlinks from the relay: devices reach it only by direct routes.`,
      line: "A device connected through the relay now loses that connection.",
      confirm: "Stop",
    },
  },
  refusal: {
    held: (host: string) => `Another change of ${host}'s remote access is still being checked: nothing was sent.`,
    storage: "It couldn't be written down on this device first: nothing was sent.",
    notRead: (host: string) => `${host}'s setting isn't read yet: nothing was sent.`,
    conflict: (host: string) => `${host}'s setting changed since this page read it: nothing was changed. It is read again.`,
    other: (host: string, code: string) => `${host} did not change it (${code}).`,
    notVerified: "Whoever is at this computer isn't verified now: nothing was sent. Verify, then change it again.",
  },
  /** This computer's Host in its application's own window (KD-63 K5; Figma This Mac MA, MC0–MC5):
   * its owner, verified, sees and changes every way in, no pairing with itself. */
  owner: {
    title: "Access on this Mac",
    lead: "Use this Mac without pairing. Confirm changes with the usual system verification.",
    reading: "Reading…",
    unreadable: (host: string) => `Couldn't read ${host}'s remote access.`,
    tryAgain: "Try again",
    notVerified: "Verify on this Mac first",
    notVerifiedLead: "Remote access is shown and changed only while whoever is at this Mac is verified.",
    verify: "Verify",
    stale: (host: string, when: string) => `${host} isn't answering now: shown as last read ${when}, not current.`,
    /** A reading refused as whoever is here is no longer verified: not readable now, read again once verified. */
    notVerifiedRead: (host: string, when: string) => `Whoever is at this computer isn't verified now, so ${host} can't be read: shown as last read ${when}, not current. Verify to read it again.`,
    rows: { nearby: "Nearby access", outside: "Automatic remote access", relay: "Relay service" },
    pages: {
      nearby: {
        on: { title: "Turn on nearby access?", lead: "People on this network will see this Mac. Every new device still needs your approval.", line: "Being found grants nothing: a device still pairs with the Host's code and your approval." },
        off: { title: "Turn off nearby access?", lead: "This Mac stops announcing itself on this network.", line: "Paired devices keep their access and reach it by its other routes." },
      },
      outside: {
        on: { title: "Turn on automatic remote access?", lead: "This Mac asks its router to let paired devices in from outside this network.", line: "Whether a network lets a connection in can't be promised: only a device on another network can verify a route." },
        off: { title: "Turn off automatic remote access?", lead: "This Mac removes the mappings it asked for and stops publishing routes from outside.", line: "A public address set in this Mac's settings stays open: it is managed separately." },
      },
      relay: {
        on: { title: "Turn on relay service?", lead: "This Mac links to the relay service set on it, so paired devices can reach it when no direct route works.", line: "Encrypted end to end with this Mac's own key: the relay sees who connects and how much, never the content. Each device still chooses whether to use it." },
        off: { title: "Turn off relay service?", lead: "This Mac unlinks from the relay: devices reach it only by direct routes.", line: "A device connected through the relay loses that connection." },
      },
    },
    turnOn: "Turn on and verify",
    turnOff: "Turn off and verify",
    cancel: "Cancel",
    verification: { caption: "System verification", title: "Confirm this change on your Mac", line: "No pairing or new account is needed." },
    verifying: "Waiting for the system verification…",
    verifyCanceled: "The verification was canceled: nothing was changed.",
    sending: (part: string, on: boolean) => `Turning ${part} ${on ? "on" : "off"}…`,
    done: (host: string, part: string, on: boolean) => `${host} confirmed: ${part} ${on ? "on" : "off"}.`,
    /** Applied, and no reading since yet: what is shown was read before the change. */
    doneBefore: (host: string, part: string, on: boolean) => `${host} confirmed: ${part} ${on ? "on" : "off"}. What's shown was read before this change: not confirmed since.`,
    /** Applied, and a reading after it found it otherwise (another change since): that reading's
     * word, with its time, never how it stands now. */
    doneSince: (host: string, part: string, on: boolean, found: boolean, when: string) => `${host} confirmed: ${part} ${on ? "on" : "off"}. A reading after it found it ${found ? "on" : "off"} (${when}).`,
    rereading: (host: string) => `Reading ${host} again…`,
    kept: { label: "Configured public address", value: "Managed separately · May remain open", read: (when: string) => `This Mac · read ${when}` },
    independent: "Nearby access, automatic access and relay service work independently. Each device chooses whether to use the relay.",
    back: "Access",
  },
};
