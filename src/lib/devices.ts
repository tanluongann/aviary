// Native device descriptors shared by the browser approval page and the settings list. The bridge
// normalises platform names before storing them; this only turns the known ones into labels.

export interface NativeDevice {
  id: string;
  name: string;
  platform: string;
  createdAt: string;
  lastSeenAt: string | null;
  current?: boolean;
}

export interface DeviceRequest {
  code: string;
  name: string;
  platform: string;
  status: "pending" | "approved" | "denied" | "expired";
  requestedAt: string;
  expiresAt: string;
}

export function platformLabel(platform: string): string {
  switch (platform) {
    case "android":
      return "Android";
    case "ios":
      return "iOS";
    case "ipados":
      return "iPadOS";
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
    case "web":
      return "Web";
    default:
      return platform && platform !== "other" ? platform : "Unknown device";
  }
}
