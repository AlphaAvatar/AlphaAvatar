# App navigation

The App's pages by function, how a person moves between them, and what leaving, going up, closing and cancelling each do.
The code's layout is in [App architecture](architecture.md); what the Host pages show is in [Hosts in the App](hosts.md).

## Sections

The App has three sections: Interaction, Workbench and Settings.
Interaction and Workbench keep their places for later batches; their header has Interaction, Workbench and the Settings button.
Settings holds this App's pages (its preferences, the Hosts saved here) apart from the Host it manages.
Getting started (first use, installing help, pairing) is a flow opened over a section, not a section of its own.
The desktop application's Host window is outside all of them: it has none of the App's sections or navigation.

## Page hierarchy

Pages are nested by function.
A Host's functions are Overview, Access, Avatar, Setup and Doctor; the App has the ones implemented so far, and Doctor gets a page and an entry only with the batch that implements it.

| Page | Route | Goes up to | Listed under |
| --- | --- | --- | --- |
| Settings | `/settings` | (none) | This App: Overview |
| Preferences | `/settings/preferences` | Settings | This App: Preferences |
| Language | `/settings/preferences/language` | Preferences | This App: Preferences |
| Hosts | `/settings/hosts` | Settings | This App: Hosts |
| A Host's Overview | `/settings/host/<id>` | Hosts | This Host: Overview |
| Its Connection details | `/settings/host/<id>/connection` | the Host's Overview | This Host: Overview |
| Its save mode | `/settings/host/<id>/save-mode` | the Host's Connection details | This Host: Overview |
| Its Access | `/settings/host/<id>/access` (this computer's Host: `?from=<page>`, the page of this Host's it was opened from, which Back returns to) | the Host's Overview | This Host: Access |
| Its Remote access | `/settings/host/<id>/remote` | the Host's Access | This Host: Access |
| This device's relay use for it | `/settings/host/<id>/relay` (`?from=connection` or `?from=remote`: Back returns there; Remote access by default) | its Remote access, its Connection details | This Host: Access, or Overview from Connection details |
| Its Setup | `/settings/host/<id>/setup` | the Host's Overview | This Host: Setup |
| A saved bundle's editor | `/settings/host/<id>/setup/edit?bundle=<name>` (`&focus=<location>`: the setting a repair opens; `&server=1`: that setting a service's address, edited, checked and saved alone on its own page, every other change of the draft kept, Cancel putting back the input held when the page opened, merged over the latest reading, its review returning there; `&setup=1`: opened from its Setup under way, Back and Continue return there, and a file's text opened from it is that Setup's too) | the Host's Setup, or its Setup under way | This Host: Setup |
| A configuration file's text | `/settings/host/<id>/setup/file?file=<name>` (`&line=<n>`, `&bundle=<name>`: Back returns to that editor; with `&setup=1`, to that bundle's Setup instead, also once a save is let go and the file read again) | the editor, or the Host's Setup | This Host: Setup |
| The repair after an upgrade | `/settings/host/<id>/setup/repair` | the Host's Setup | This Host: Setup |
| A new configuration, or a Setup under way | `/settings/host/<id>/setup/new` (`?bundle=<name>`: its Setup, taken up where it stands, each of its five steps a page of its own, the sign-in returning to its credentials step; `&from=credentials`: back from its credentials page as the person asked there to check, which it moves on past, only forward, and checks) | the Host's Setup | This Host: Setup |
| A bundle's credentials | `/settings/host/<id>/setup/credentials?bundle=<name>` (`&setup=1`: opened from its Setup under way, Back and Continue return there) | the Host's Setup, or its Setup under way | This Host: Setup |
| Restarting the Host | `/settings/host/<id>/restart` (`?bundle=<name>`: asked from that Setup, which it returns to) | the Host's Setup, or its Setup under way | This Host: Setup |

- Connection details is a page of Overview's (the Overview's Connection details row): the list keeps Overview chosen there, and the path goes up to Overview. It is reached from Overview whatever this device's access, so a Host not paired, unreachable or of another identity is seen and repaired there (its routes, its identity, forgetting it on this device). It never takes Access's gate.
- Access is listed for a remote Host once this device is paired and confirmed with it; for this computer's Host, Access is its page in Settings that asks the desktop application to open its Host window and says what the application answered (opening, open with Open again, not opened with Try again, or no application to ask), never moving on by itself. Opened from another page of this Host's (its Setup and the stage it is at, its Avatar, its Connection details), its Back returns to that page as it was, nothing of it checked, saved, turned on or started again; opened from nowhere of this Host's, to its Overview. In every state the Host's list and the compact menu keep Access as the function shown (pressing it asks the application again, never while an ask is unanswered); an answer arriving after the page is left moves nothing. Its Remote access route for this computer's Host is that same page; its relay use, never needed there, returns to where it was opened from.
- Remote access is a page of Access's: a row of Access for any paired device, view only whatever it holds (the Host's own user changes it, in Access on this Mac); the path goes up to Access, and its Connection facts add themselves after it.
- Setup shows the Host's configuration as it stands, and opens each saved bundle's editor, a file's text and the repair after an upgrade: pages of Setup's, the path going up to Setup ([Setup: editing a saved bundle](hosts.md#setup-editing-a-saved-bundle)).
- Opening a Host's page makes it the Host Settings manages and supervision checks; that choice is the page's only while it shows that Host, and Interaction and Workbench do not follow it.
- Getting started's pages keep their own addresses: `/welcome` (Add a Host), `/install` (Get AlphaAvatar), `/pair`, `/scan` and `/nearby` (devices on this network). Opened from Settings they are pages of Settings: the path Settings › Hosts › Add Host › the page, and Back to app.
- The Host window's pages are `/host-window` (its home), `/host-window/access`, `/host-window/remote` (Access on this Mac, from Access; each setting a view of its own), `/host-window/request` and `/host-window/recovery` (`?next=remote`: once verified, Back to Access on this Mac returns there, which reads again; Review devices is always the paired devices, `/host-window/access?view=devices`).

## Leaving, going up, closing and cancelling

Four things move a person away from what they see, and each does only its own:

| Action | Where | What it does |
| --- | --- | --- |
| Back to app | Every Settings page | Leaves Settings for the page it was opened from. |
| A page of the path | Every Settings page below Settings | Goes up to that page, within Settings. |
| Close | Getting started; the Host window | Closes that flow or window. |
| Cancel, Withdraw, Revoke | The page whose action it is | Ends an action on this device or on the Host, asked first where it changes the Host. |

None does another's work: leaving or closing a page never withdraws a pairing, revokes access or cancels what runs in the background.
A page left moves nowhere afterwards: what it began goes on, but a move its end would make (back where it was asked from, on to a next step) happens only while that page is still the one shown, never once it was left for now, closed, or replaced by another page or another Host's.

### Back to app

Back to app leaves Settings from any of its pages, however many were visited.
It uses the record of the flows open (`components/shell/navigation.tsx`): opened over a page, Settings returns to that page as it was, by the history's Back when it was the entry just before, else in Settings' place.
Opened from nowhere (a link, the first page), it goes where the App opens: getting started while no Host is saved, else Interaction.
Each open flow is tied to its place in the history, so going back past it, by any number of entries, leaves it, and going forward to its very entries again returns to it.

Settings pages have no back or close of their own, and Settings shows none of the sections' buttons: Back to app is its one way out.

### Going up the path

Each Settings page shows its path, Settings first; each page above the one shown is a link to it, and the page shown is not.
Going up takes the page's place (nothing stacks), and it leaves no flow.
A Host's Access, Setup and Connection details go up to the Host's Overview, and the Overview to the Hosts.
A view inside the Access page (the invitation form, an invitation, the requests waiting, a request and its details, the paired devices, a device and its authorization) adds itself to the path after Access, which returns to the list: nothing is sent, withdrawn or cancelled by it. Going back from a view returns to the view it came from: a device to the paired devices, a request to the requests waiting (several), a revocation being confirmed to its device; Remote access's own views (its connection facts, the other ways to connect, a part's page, a page asking before a change) go back to the one they were opened from, and one opened from Access (the Host's relay service) back to Access.
The path names each step by its own title: Access returns to the Access list (Remote access leaves for it), and the view above, when one of the page's own, is named for that view (Paired devices, Pending requests, a device, Other ways to connect) and returns to it. Review devices opens the paired devices.
On Large and Laptop the page above is also a link over the content ("← Access"), on any page below a function of the column; a function's own page has none.
Adding a Host opened from Settings goes up through Add Host to Add a Host, and through Hosts or Settings out of it, closing it up to that page.

A page action that returns is the page's own: the Language page's Done returns to Preferences; the save mode opened from pairing (Change save mode) returns to that pairing page when done.
In the Host window, which has no path, each view keeps one Back at the top: to Access from a view, to the window's home from Access. Recovering access has none while an operation or its result is pending (the system's prompt, opening or closing the window, a window open, a result not known, another Host answering): going back would drop the operation being checked, and verifying again would send a new one; the window's Close stays.
On the first launch of the desktop application, this computer's Host's page has Settings' frame but is getting started's: its Back to app closes getting started where it belongs (Interaction), never to the App's start, which would show it again.

### Closing a flow

Getting started opened at first use or by a link closes by Close Onboarding, to the page it was opened from (opened directly, to where it belongs); where Back and Close of adding a Host lead otherwise is still open in the design, so no page is guessed for them.
Opened from Settings it has no Close: Back to app leaves Settings and it together, for where Settings was opened from.
Settings opened from getting started closes back to it; getting started hands over to Settings only when it finishes on the Host just paired (Open Host), and Settings then returns where getting started was opened from.
The open flows are read from the history as it moves: going back past one, or forward to it again, shows its pages in their own frame.
The pairing page remembers which invitation each history entry took: coming back to the entry does not begin it again, while another invitation, even one the system opens on the page shown, is taken.

### Cancelling, and results not known

- **Pairing.** Leaving or closing the pairing page withdraws nothing: coming back resumes the same request. Pause waiting (the Waiting paused page) stops the automatic checks to come. A check already under way (reach, prove, poll) may still finish and bring the Host's answer: a decline ends the request, and an approval is confirmed and saved as this same pairing, never a new request. Pausing is not withdrawing, and does not promise that nothing more is sent. The page names the Host, keeps the request (its ID under Details), says its latest result is not checked and that a check under way may still update it, and Resume waiting checks that same request. Only Cancel request (or Withdraw request) withdraws it; if the Host approved it first, this device's access is removed instead (it revokes itself; other devices keep theirs). Choosing the paired Host as the one this App manages belongs to the pairing page: left before that choice is written, it is not written, and it finishes when the page is shown again, asking the Host nothing again. A withdrawal asked about is of that request: once it ends, or another is made for the same Host, the question goes, and the confirmation is checked against the request shown before anything is sent; with no request held for the Host (its credential gone) no withdrawal is offered, and the service withdraws nothing when asked about no request, in this tab or another.
- **Access.** A change sent (a decision, an invitation, a revocation, a change of remote access) is held until the Host settles it, whatever page comes and goes; Keep checking, Continue checking, Check decision and Check invitation ask about the same operation, never make it again, and say Checking… while they do (the Decision not confirmed and Invitation not confirmed pages). A decision being recorded shows its device and Host, busy, with nothing to press; an approval is history (Request approved, Done back to Access), current access being Paired devices' to say. View requests on an invitation opens the one request waiting when it is the only one and decided here, the list otherwise.
- **Disconnect, Forget and Revoke** each change one thing ([Hosts in the App](hosts.md#disconnect-forget-and-revoke)): disconnecting and forgetting are asked on the Host's Connection page, revoking is the Host's, from Access.
- **Save mode.** Leaving the page keeps a move as it stands; Check local save reads back the same move, and Retry local move is a new attempt only after one that did not move.
- **Preferences.** Keep checking reads back the same save; choosing again is never needed.

### The Host window

The Host window is the desktop application's own window for this computer's Host, with its own Close and its pages' own Back; it never shows Settings' frame.
Closing it decides nothing: no request is approved, rejected or cancelled by closing.
Its pages decide only inside that window; in a browser or the App window they decide nothing and say so.

## Adding a Host: its entries

Adding a Host (`screens/settings/hosts/add`) has several entries, and each shows only the steps its entry, the platform and the current state need.

| Entry | What it opens |
| --- | --- |
| First use (the App on a phone, the Web App) | Add a Host: three groups. Nearby: devices on this network (a browser's page says it cannot look). With an invitation: scan one where the device can (elsewhere, Can't scan a code? says why), or open one. More options: enter details (address and code), saved Hosts when there are some, Get AlphaAvatar. |
| First use (the desktop application) | This computer's Host's page, in Settings' frame: the application connects it by itself. |
| Settings → Connect another device; Hosts → Add Host | Add a Host, as a page of Settings, on every client (the desktop application's too). |
| Settings → Set up a Host | Get AlphaAvatar: where to install, the downloads, and, for a browser on the computer whose Host is already installed, Authorize this browser. |
| An invitation link | Pairing with the Host it names: scanned in the App (iPhone), opened by the system, pasted, or its address and code entered. |
| A page served by this computer's Host | "Authorize this browser" for this client; when the Host takes no local request now, the page says why. |

In the desktop application, Other Hosts opens the saved Hosts over the first-use page (closing back to it), where Add Host pairs others; once connected, Manage this Host hands getting started over to this Host's page in Settings.
Adding a Host connects and authorizes this App; configuring a Host (its capabilities, `alphaavatar setup`, the Host's Setup page) is separate.

## A Host's facts

A Host's facts are shown axis by axis (`components/host/facts.ts`): what was never read is unknown, what was read before the connection was lost is "last seen" with its time, and only a state about the Host a page names reaches it.
A page offers only what this App can do: checking again, pairing where the device is not paired or its refused credential was removed (never for a 403), routes entered here, and forgetting a Host on this device.
There is no install, update or diagnosis button. Starting and stopping the Avatar are on its page, each reviewed on a page of its own before anything is sent, and offered only to a device holding manage access ([the Avatar page](hosts.md#the-avatar-page)).
Starting and stopping the management service is only in the desktop application, for this computer's management service, never the Avatar.
Outcomes not known are said to be unknown, never failed.

## Layouts and accessibility

The layouts follow the design's four frames, chosen by the width the text has (the window's width divided by the text scale), so text at 200% reflows a laptop's page into fewer columns:

| Layout | Width the text has | Settings' frame |
| --- | --- | --- |
| Large | 1680 and more | A column of 272: Back to app, then the section's pages; the path in the header. |
| Laptop | 1180 and more | The same, in a column of 232. |
| Tablet | 720 and more | No column; the compact header: the path to the page above on the left, the page under it; a Host's functions in the middle, behind the current one's menu; Back to app, a round button, on the right. |
| Mobile | below 720 | The same compact header: the page just above on the left (its name on one line, said whole), a Host's functions in the middle, Back to app on the right. |

Every layout keeps the same order of focus as it reads: navigation, header, page, the page's actions.
A page's actions follow its content, inside the scroll, one under another at every size, 12 apart: on a phone each the column's width, wider at most 360 from the text's edge. Their order is the page's, never their emphasis: a task puts its main action first; the final confirmation of opening a way in, stopping a service, withdrawing or revoking puts Cancel first and the action it confirms after it. The content is at most 960 wide on Large, 860 on Laptop and 760 on Tablet. A page asking before a change, the paired device's identity and withdrawing a request are pages of their own, not dialogs; their Cancel and Back return to where they were asked from, sending nothing.
The compact header's middle stays centered while the left leaves it room, moves right of a long left (at least 12 points from each side). Short even then, the left shortens its name first, to its shortest; only then (a large text on a narrow phone) does the middle's label end in an ellipsis on one line, never over its neighbours; both are said whole. Each label has its role's widest, as a text: on a phone the page above 80 and the middle's 104; on a tablet each ancestor of the path 96, the page above 180 and the middle's 440 (the 84 + 140 a phone 320 wide shares is the two controls', not their labels'). The menu opens under it. Settings itself has no page above: on a phone it shows only Back to app; its title is the page's heading.
A section's functions are not numbered; a flow's steps are, and only the column shows them.
The section menu says which function is current; choosing another takes this page's place, and the current one, the scrim or Escape only closes it.
This App's pages have no menu without the column: Settings itself lists them, and each goes up to it. A page reached by a link whose function is not listed for this device (a Host's Access before pairing) is named in the menu as itself; no other function is said to be current, and the restriction stays.
A setting's value goes under its name when both do not fit: labels wrap between words, never inside one, and are never shrunk.
Each page of the path is a link with its hint, the page shown is a header, and the page chosen in a list is said to be the page shown.
Controls are at least 44 points, the one with keyboard focus has a 2-point blue ring, dialogs keep focus while open, close on Escape and return focus, and a state's color always stands beside its name.
