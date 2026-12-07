/**
 * Installing a Host, as guidance only: what to run on the computer, from the project's README and
 * quick start. The App installs nothing and starts nothing; it can open the quick start.
 */
import { Linking } from "react-native";

import { FactCard, Note, PageHeading, Panel } from "../../../../../components/content/blocks";
import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { AddHostShell } from "../AddHostShell";

export const QUICK_START = "https://docs.alphaavatar.io/get-started/quickstart";

const INSTALL = "curl -fsSL https://github.com/AlphaAvatar/AlphaAvatar/releases/latest/download/install.sh | bash";

export function InstallScreen() {
  const navigate = useNavigate();
  return (
    <AddHostShell
      step={0}
      onClose={() => navigate.close("onboarding", paths.interaction)}
      footer={{
        actions: [
          { label: "Open the quick start", onPress: () => void Linking.openURL(QUICK_START).catch(() => undefined) },
          { label: "Connect to a Host", onPress: () => navigate.replace(paths.welcome), primary: true },
        ],
      }}
    >
      <PageHeading eyebrow="Installation guide" title="Install the Host on a computer" lead="Run these on the computer that will run AlphaAvatar. This App cannot install or start a Host." />
      <Panel
        side={
          <>
            <Note title="Which computer">The release package runs on Linux x86_64 with glibc 2.28 or newer. Other systems can run the Host from source: the quick start says how.</Note>
            <Note title="No provider credentials here">Model and service keys are set up on the computer. Pairing this App never asks for them.</Note>
          </>
        }
      >
        <FactCard fact={{ caption: "1 · Install", title: "Install the latest release", code: INSTALL, lines: ["The installer offers to run setup right away."] }} />
        <FactCard fact={{ caption: "2 · Set up", title: "Choose the capabilities, then check them", code: "alphaavatar setup\nalphaavatar doctor" }} />
        <FactCard fact={{ caption: "3 · Start and pair", title: "Keep the Host running, then show a pairing code", code: "alphaavatar host start\nalphaavatar host pair", lines: ["Then return here to connect."] }} />
      </Panel>
    </AddHostShell>
  );
}
