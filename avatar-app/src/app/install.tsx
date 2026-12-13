import { useEffect, useMemo, useState } from "react";

import { paths, useNavigate } from "../components/shell/navigation";
import { textOut } from "../platform/share";
import { InstallScreen } from "../screens/settings/hosts/add/install/InstallScreen";
import { useServices } from "../services/react";

export default function Install() {
  const navigate = useNavigate();
  const { pairing, client } = useServices();
  const out = useMemo(() => textOut(), []);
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
  return <InstallScreen client={client.kind} onAuthorizeHere={authorizeHere} share={out.share} />;
}
