/**
 * First use (Figma D00 on a device, D01 in a browser): how to connect this App to a Host, and
 * where installing one is explained. In the desktop application, this computer's Host instead:
 * found and connected by the application itself, with no address, code or approval; this page
 * only says how far that went, and what the user can do where it stopped (start the management
 * service, use the Host running now). Nothing here acts on a Host otherwise. The App has no
 * camera scanner: the system camera opens an invitation's code, which opens the App's pairing
 * page; an invitation can be pasted, or an address and code entered by hand.
 */
import { Body, FactCard, Grid, GridCell, Note, PageHeading, Panel, type FactModel } from "../../components/content/blocks";
import { Button, type ButtonProps } from "../../components/controls/inputs";
import { paths, useNavigate } from "../../components/shell/navigation";
import type { LocalHostStep } from "../../services/hosts/local-host";
import { OnboardingShell } from "./OnboardingShell";

/** This computer's Host, in the desktop application. */
export interface ThisComputer {
  readonly step: Exclude<LocalHostStep, { step: "unsupported" }>;
  readonly onStart: () => void;
  readonly onRetry: () => void;
  readonly onUseRunning: () => void;
  readonly onContinue: () => void;
}

export interface WelcomeScreenProps {
  readonly web: boolean;
  readonly hasHosts: boolean;
  /** This page is served by a Host on this same computer: ask it as this computer's first
   * device, without a code (Figma O10 "Host already installed" → O12). */
  readonly onAuthorizeHere?: () => void;
  readonly thisComputer?: ThisComputer;
}

interface ComputerPage {
  readonly title: string;
  readonly lead: string;
  readonly fact: FactModel;
  readonly status?: string;
  readonly actions: readonly ButtonProps[];
}

function computerPage({ step, onStart, onRetry, onUseRunning, onContinue }: ThisComputer): ComputerPage {
  const caption = "This computer";
  switch (step.step) {
    case "finding":
      return {
        title: "Connecting to this computer",
        lead: "AlphaAvatar is finding the Host on this computer. No address, code or approval is needed.",
        fact: { caption, title: "Connecting…", tone: "waiting" },
        status: "Connecting…",
        actions: [],
      };
    case "saved":
      return {
        title: "Connected to this computer",
        lead: "AlphaAvatar manages the Host on this computer directly.",
        fact: { caption, title: "Connected", tone: "healthy", lines: ["No pairing needed: you are this computer's user."] },
        actions: [{ label: "Continue", onPress: onContinue, primary: true }],
      };
    case "changed":
      return {
        title: "Another Host runs on this computer",
        lead: "It is not the Host AlphaAvatar saved for this computer, so nothing was read from it.",
        fact: { caption, title: "Not connected", tone: "failed", lines: ["Use it instead: the Host saved before is removed from this app. Nothing changes on either Host."] },
        actions: [{ label: "Use the Host running now", onPress: onUseRunning, primary: true }],
      };
    case "unreadable":
      return {
        title: "Couldn't connect to this computer's Host",
        lead: "Nothing was changed on this computer.",
        fact: { caption, title: "Not connected", tone: "failed", lines: [step.problem] },
        actions: [{ label: "Try again", onPress: onRetry, primary: true }],
      };
    case "service":
      switch (step.service.state) {
        case "stopped":
          return {
            title: "Start the management service",
            lead: "The Host on this computer is installed, but its management service is not running.",
            fact: { caption, title: "Management service stopped", tone: "inactive" },
            actions: [{ label: "Start management service", onPress: onStart, primary: true }],
          };
        case "failed":
          return {
            title: "The management service didn't start",
            lead: "AlphaAvatar could not connect to the Host on this computer.",
            fact: { caption, title: "Not running", tone: "failed", lines: [step.service.problem ?? "It stopped, or could not start."] },
            actions: [{ label: "Try again", onPress: onStart, primary: true }],
          };
        case "other_version":
          return {
            title: "Another version of the Host is running",
            lead: "A Host of another release runs for this computer's user, so AlphaAvatar did not connect to it.",
            fact: { caption, title: "Not connected", tone: "failed", lines: ["Quit the other version, then try again."] },
            actions: [{ label: "Try again", onPress: onRetry, primary: true }],
          };
        case "starting":
        case "stopping":
          return {
            title: step.service.state === "starting" ? "Starting the management service" : "The management service is stopping",
            lead: "This takes a moment.",
            fact: { caption, title: step.service.state === "starting" ? "Starting…" : "Stopping…", tone: "waiting" },
            status: "Working…",
            actions: [],
          };
        case "running":
          return { title: "Connecting to this computer", lead: "", fact: { caption, title: "Connecting…", tone: "waiting" }, actions: [] };
      }
  }
}

export function WelcomeScreen({ web, hasHosts, onAuthorizeHere, thisComputer }: WelcomeScreenProps) {
  const navigate = useNavigate();
  const close = () => navigate.close("onboarding", paths.interaction);
  const manual = () => navigate.replace(paths.pair({}));
  const invitation = () => navigate.replace(paths.pair());
  const install = () => navigate.replace(paths.install);

  if (thisComputer !== undefined) {
    const page = computerPage(thisComputer);
    return (
      <OnboardingShell step={0} onClose={close} footer={{ status: page.status, actions: [{ label: "Connect another Host", onPress: invitation }, ...page.actions] }}>
        <PageHeading eyebrow="Welcome to AlphaAvatar" title={page.title} lead={page.lead} />
        <Panel side={<Note title="Not the Avatar">The management service lets AlphaAvatar find and manage the Host on this computer. Starting it does not start the Avatar.</Note>}>
          <FactCard fact={page.fact} />
        </Panel>
      </OnboardingShell>
    );
  }

  if (web) {
    return (
      <OnboardingShell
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
      </OnboardingShell>
    );
  }

  return (
    <OnboardingShell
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
    </OnboardingShell>
  );
}
