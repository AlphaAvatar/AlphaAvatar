import { Camera, CameraView, type PermissionResponse } from "expo-camera";
import { StyleSheet } from "react-native";

import type { CameraAccess, CodePreviewProps, CodeScanner } from "./types";

/** iOS: refused once, the system asks no more (`canAskAgain` false): only Settings changes it. */
function accessOf(answer: PermissionResponse): CameraAccess {
  if (answer.granted) return "granted";
  return answer.canAskAgain ? "undetermined" : "denied";
}

/** Whether this device has a camera to scan with (a simulator has none). */
async function available(): Promise<boolean> {
  try {
    return await CameraView.isAvailableAsync();
  } catch {
    return false;
  }
}

/** The back camera, reading QR codes only while `active` (off, nothing is read and the camera
 * stops). */
function Preview({ active, onCode }: CodePreviewProps) {
  return <CameraView style={StyleSheet.absoluteFill} facing="back" active={active} barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={active ? ({ data }) => onCode(data) : undefined} />;
}

/** iOS: the camera, through expo-camera. */
export function codeScanner(): CodeScanner {
  return {
    access: async () => ((await available()) ? accessOf(await Camera.getCameraPermissionsAsync()) : "unavailable"),
    ask: async () => ((await available()) ? accessOf(await Camera.requestCameraPermissionsAsync()) : "unavailable"),
    Preview,
  };
}
