/**
 * First use (Figma D00 on a device, D01 in a browser): how to add a Host to this App, and where
 * installing one is explained (in the desktop application, this computer's Host is connected
 * instead: `../this-computer`). Nothing here acts on a Host. The App has no camera scanner: the
 * system camera opens an invitation's code, which opens the App's pairing page; an invitation
 * can be pasted, or an address and code entered by hand.
 */
import { Body, FactCard, Grid, GridCell, Note, PageHeading, Panel } from "../../../../../components/content/blocks";
import { Button } from "../../../../../components/controls/inputs";
import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { AddHostShell } from "../AddHostShell";

export interface WelcomeScreenProps {
  /** A page in a browser (not the desktop application's window, nor the App on a device). */
  readonly browser: boolean;
  readonly hasHosts: boolean;
  /** This page is served by a Host on this same computer: ask it as this computer's first
   * device, without a code (Figma O10 "Host already installed" → O12). */
  readonly onAuthorizeHere?: () => void;
}

export function WelcomeScreen({ browser, hasHosts, onAuthorizeHere }: WelcomeScreenProps) {
  const navigate = useNavigate();
  const close = () => navigate.close("onboarding", paths.interaction);
  const manual = () => navigate.replace(paths.pair({}));
  const invitation = () => navigate.replace(paths.pair());
  const install = () => navigate.replace(paths.install);


  if (browser) {
    return (
      <AddHostShell
        step={0}
        onClose={close}
        footer={{
          actions:
            onAuthorizeHere !== undefined
              ? [
                  { label: "I have a Host address", onPress: manual },
                  { label: "Authorize this browser", onPress: onAuthorizeHere, primary: true },
                ]
              : [
                  { label: "I have a Host address", onPress: manual },
                  { label: "Open installation guide", onPress: install, primary: true },
                ],
        }}
      >
        <PageHeading
          eyebrow="Welcome to AlphaAvatar"
          title="Connect from your browser"
          lead={onAuthorizeHere !== undefined ? "The Host on this computer opened this page: authorize this browser to manage it." : "Install the Host on a computer, then return here to connect."}
        />
        <Panel
          side={
            <>
              <Note title="Your browser cannot install a Host">Follow the guide on the computer that will run AlphaAvatar. Keep this page open while you finish.</Note>
              <Note title="Connection requirements">{"A Host address this browser trusts: HTTPS with a certificate it accepts, or the Host on this same computer. A browser cannot see a Host's own TLS key, and there is no bypass."}</Note>
            </>
          }
        >
          {/* Side by side where there is room (Figma D01, 2497:14961). */}
          <Grid>
            <GridCell>
              <FactCard fact={{ caption: "Guide", title: "Install the Host", lines: ["What to run on the computer, from the release package."] }} />
            </GridCell>
            <GridCell>
              <FactCard fact={{ caption: "Connect", title: "Host already installed?", lines: ["Open its invitation, or enter its address and pairing code, and pair this browser."] }} />
            </GridCell>
          </Grid>
          {hasHosts ? <Button label="Saved Hosts" onPress={() => navigate.go(paths.hosts)} /> : null}
        </Panel>
      </AddHostShell>
    );
  }

  return (
    <AddHostShell
      step={0}
      onClose={close}
      footer={{
        actions: [
          { label: "Open invitation", onPress: invitation, primary: true },
          { label: "Enter address & code", onPress: manual },
        ],
      }}
    >
      <PageHeading eyebrow="Welcome to AlphaAvatar" title="Connect to your computer" lead="Use your computer's Host from this App. Start with both devices on the same Wi-Fi." />
      <Panel
        side={
          <>
            <Note title="No Host yet?">
              <Body>The Host runs on the computer: this App cannot install it.</Body>
              <Button label="Installation guide" onPress={install} />
            </Note>
            {hasHosts ? (
              <Note title="Already connected before?">
                <Button label="Saved Hosts" onPress={() => navigate.go(paths.hosts)} />
              </Note>
            ) : null}
          </>
        }
      >
        <FactCard fact={{ caption: "Step 1", title: "Show the code on your computer", lines: ["Run this on the computer where the Host runs:"], code: "alphaavatar host pair" }} />
        <FactCard
          fact={{
            caption: "Step 2",
            title: "Scan and approve",
            lines: ["Scan its code with the Camera app: it opens this App's pairing page. Or open the invitation link it shows.", "Then compare the codes, and approve this device on the computer."],
          }}
        />
      </Panel>
    </AddHostShell>
  );
}
