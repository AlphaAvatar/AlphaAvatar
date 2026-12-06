import { useEffect, useState } from "react";
import { Platform } from "react-native";

import { paths, useNavigate } from "../components/shell/navigation";
import { WelcomeScreen } from "../screens/onboarding/WelcomeScreen";
import { useHostRegistry, useServices } from "../services/react";

export default function Welcome() {
  const navigate = useNavigate();
  const { registry, pairing } = useServices();
  const saved = useHostRegistry(registry);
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
  return <WelcomeScreen web={Platform.OS === "web"} hasHosts={saved.hosts.length > 0} onAuthorizeHere={authorizeHere} />;
}
