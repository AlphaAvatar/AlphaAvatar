import { paths, useNavigate } from "../../../components/shell/navigation";
import { LanguageScreen } from "../../../screens/settings/preferences/LanguageScreen";
import { usePreferences, useServices } from "../../../services/react";

export default function Language() {
  const { preferences } = useServices();
  const navigate = useNavigate();
  return <LanguageScreen preferences={usePreferences(preferences)} actions={preferences} onDone={() => navigate.replace(paths.preferences)} />;
}
