import { ProviderContext, SettingsField } from "../types";

export const getSettingsSchema = async function ({
  providerContext,
}: {
  providerContext: ProviderContext;
}): Promise<SettingsField[]> {
  void providerContext;
  return [
    {
      key: "preferredLanguage",
      type: "select",
      label: "Preferred Audio Language",
      description: "Prioritize streams with this audio language when available",
      options: [
        { label: "Auto (Best Available)", value: "auto" },
        { label: "Hindi", value: "hi" },
        { label: "English", value: "en" },
        { label: "Tamil", value: "ta" },
        { label: "Telugu", value: "te" },
        { label: "Malayalam", value: "ml" },
        { label: "Kannada", value: "kn" },
        { label: "Korean", value: "ko" },
        { label: "Japanese", value: "ja" },
      ],
      defaultValue: "auto",
    },
    {
      key: "preferredQuality",
      type: "select",
      label: "Preferred Quality",
      description: "Sort matching resolution streams first",
      options: [
        { label: "Auto (Highest)", value: "auto" },
        { label: "4K (2160p)", value: "2160" },
        { label: "1080p Full HD", value: "1080" },
        { label: "720p HD", value: "720" },
        { label: "480p SD", value: "480" },
      ],
      defaultValue: "auto",
    },
    {
      key: "allowedResolutions",
      type: "multiselect",
      label: "Allowed Resolutions",
      description: "Choose which resolutions to include in playback sources",
      options: [
        { label: "4K (2160p)", value: "2160" },
        { label: "1080p Full HD", value: "1080" },
        { label: "720p HD", value: "720" },
        { label: "480p SD", value: "480" },
        { label: "360p", value: "360" },
      ],
      defaultValue: ["2160", "1080", "720", "480", "360"],
    },
    {
      key: "deepScan",
      type: "toggle",
      label: "Always Deep Scan Servers",
      description: "Force full server scan (slower, finds extra backups; auto-enables if no stream found)",
      defaultValue: false,
    },
    {
      key: "includeDownloads",
      type: "toggle",
      label: "Include Direct MP4 Downloads",
      description: "Include direct MP4 links from AethoFlix download server (prioritized when downloading)",
      defaultValue: true,
    },
    {
      key: "embedBaseUrl",
      type: "text",
      label: "Custom Embed Mirror URL",
      description: "Override embed.aethoflix.live if the default domain changes",
      placeholder: "https://embed.aethoflix.live",
      defaultValue: "",
    },
    {
      key: "tmdbApiKey",
      type: "text",
      label: "Custom TMDB API Key (Optional)",
      description: "Leave blank to use AethoFlix's default TMDB key",
      placeholder: "Your TMDB v3 API key",
      defaultValue: "",
    },
  ];
};
