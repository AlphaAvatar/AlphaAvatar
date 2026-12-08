import { useEffect, useRef, useState } from "react";

import { paths, useNavigate } from "../components/shell/navigation";
import { ThisComputerScreen } from "../screens/settings/hosts/add/this-computer/ThisComputerScreen";
import { WelcomeScreen } from "../screens/settings/hosts/add/welcome/WelcomeScreen";
import { useHostRegistry, useLocalHost, useServices } from "../services/react";

export default function Welcome() {
  const navigate = useNavigate();
  const { registry, pairing, localHost, client } = useServices();
  const saved = useHostRegistry(registry);
  // The desktop application: this computer's Host, found by itself. Found while this page is
  // shown, the App goes on into use; already found when it opened, the page says so.
  const computer = useLocalHost(localHost);
  const foundBefore = useRef(computer.step === "saved");
  useEffect(() => {
    if (computer.step === "saved" && !foundBefore.current) navigate.replace(paths.interaction);
  }, [computer.step, navigate]);
  // The Host this page is served from, on its own computer, if any: asked once per page.
  const [here, setHere] = useState<string | null>(null);
  useEffect(() => {
    const asking = new AbortController();
    void pairing.localEntry({ signal: asking.signal }).then((found) => {
      if (!asking.signal.aborted) setHere(found);
    });
    return () => asking.abort();
  }, [pairing]);

  const authorizeHere =
    here === null
      ? undefined
      : () => {
          void pairing.beginLocal({ address: here, deviceName: "AlphaAvatar in a browser", persistence: "session" });
          navigate.replace(paths.pair());
        };
  // The desktop application: this computer's Host, connected by the application itself.
  if (computer.step !== "unsupported") {
    return (
      <ThisComputerScreen
        step={computer}
        name={saved.hosts.find((host) => host.local)?.name ?? "this computer"}
        entryId={computer.step === "saved" ? computer.entryId : null}
        onStart={() => void localHost.startService()}
        onRetry={() => void localHost.find()}
        onUseRunning={(reviewed) => void localHost.useRunning(reviewed)}
        onCheckReplacement={() => void localHost.checkReplacement()}
        onContinue={() => navigate.replace(paths.interaction)}
      />
    );
  }
  return <WelcomeScreen browser={client.kind === "browser"} hasHosts={saved.hosts.length > 0} onAuthorizeHere={authorizeHere} />;
}
