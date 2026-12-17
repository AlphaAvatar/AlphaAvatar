import { paths, useNavigate } from "../../../components/shell/navigation";
import { PreferencesScreen } from "../../../screens/settings/preferences/PreferencesScreen";
import { usePreferences, useServices } from "../../../services/react";

export default function Preferences() {
  const { preferences } = useServices();
  const navigate = useNavigate();
  return <PreferencesScreen preferences={usePreferences(preferences)} actions={preferences} onLanguage={() => navigate.replace(paths.language)} />;
}
