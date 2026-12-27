import { ProviderContext, SettingsField } from "../types";

export const getSettingsSchema = async function ({
  providerContext,
}: {
  providerContext: ProviderContext;
}): Promise<SettingsField[]> {
  void providerContext;
  return [
    {
      key: "preferredQuality",
      type: "select",
      label: "Preferred Quality",
      description: "Choose which encode quality to resolve first",
      options: [
        { label: "Auto (Highest)", value: "auto" },
        { label: "1080p Full HD", value: "1080" },
        { label: "720p HD", value: "720" },
        { label: "480p SD", value: "480" },
      ],
      defaultValue: "auto",
    },
    {
      key: "preferredCodec",
      type: "select",
      label: "Preferred Codec",
      description: "Prefer x264 (widest compatibility) or HEVC 10bit (smaller size)",
      options: [
        { label: "Any", value: "any" },
        { label: "H.264 / x264", value: "h264" },
        { label: "HEVC / x265 10bit", value: "hevc" },
      ],
      defaultValue: "any",
    },
    {
      key: "preferredHost",
      type: "select",
      label: "Preferred File Host",
      description: "Try this host first when resolving unlocked archive links",
      options: [
        { label: "Auto (HubCloud first)", value: "auto" },
        { label: "HubCloud", value: "HubCloud" },
        { label: "GDFlix", value: "GDFlix" },
      ],
      defaultValue: "auto",
    },
    {
      key: "archiveBaseUrl",
      type: "text",
      label: "Custom Archive URL (Optional)",
      description: "Override archive.toonworld4all.me if the mirror changes",
      placeholder: "https://archive.toonworld4all.me",
      defaultValue: "",
    },
  ];
};
