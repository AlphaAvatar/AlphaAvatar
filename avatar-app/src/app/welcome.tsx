import { useEffect, useMemo, useRef } from "react";

import { paths, useNavigate } from "../components/shell/navigation";
import { codeScanner } from "../platform/camera";
import { ThisComputerScreen } from "../screens/settings/hosts/add/this-computer/ThisComputerScreen";
import { WelcomeScreen } from "../screens/settings/hosts/add/welcome/WelcomeScreen";
import { useHostRegistry, useLocalHost, useServices } from "../services/react";

export default function Welcome() {
  const navigate = useNavigate();
  const { registry, localHost, nearby } = useServices();
  const saved = useHostRegistry(registry);
  // The desktop application: this computer's Host, found by itself. Found while this page is
  // shown, the App goes on into use; already found when it opened, the page says so.
  const computer = useLocalHost(localHost);
  // Opened from Settings (Connect another device, Hosts' Add Host) it is Add a Host on every
  // client, the desktop application's too (Figma D00 5520:6869): another computer's Host, this
  // computer's being saved by itself. Its first use is this computer's Host's page.
  const own = computer.step !== "unsupported" && navigate.below("onboarding") !== "settings";
  const foundBefore = useRef(computer.step === "saved");
  useEffect(() => {
    if (own && computer.step === "saved" && !foundBefore.current) navigate.replace(paths.interaction);
  }, [computer.step, navigate, own]);
  const scans = useMemo(() => codeScanner() !== null, []);

  // The desktop application: this computer's Host, connected by the application itself.
  if (own) {
    return (
      <ThisComputerScreen
        step={computer}
        name={saved.hosts.find((host) => host.local)?.name ?? null}
        entryId={computer.step === "saved" ? computer.entryId : null}
        onStart={() => void localHost.startService()}
        onRetry={() => void localHost.find()}
        onUseRunning={(reviewed) => void localHost.useRunning(reviewed)}
        onCheckReplacement={() => void localHost.checkReplacement()}
        onContinue={() => navigate.replace(paths.interaction)}
      />
    );
  }
  return <WelcomeScreen hasHosts={saved.hosts.length > 0} scans={scans} finds={nearby.snapshot().step !== "unsupported"} />;
}
