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
      description: "Prioritize streams matching this resolution when available",
      options: [
        { label: "Auto (Highest)", value: "auto" },
        { label: "1080p Full HD", value: "1080" },
        { label: "720p HD", value: "720" },
        { label: "480p SD", value: "480" },
      ],
      defaultValue: "auto",
    },
    {
      key: "preferredServer",
      type: "select",
      label: "Preferred Source Type",
      description: "Prefer streaming embeds (HLS) or direct download hosts (HubCloud/GDFlix)",
      options: [
        { label: "Auto (Streaming embeds first)", value: "auto" },
        { label: "Streaming Embeds", value: "embed" },
        { label: "Download Hosts (HubCloud/GDFlix)", value: "download" },
      ],
      defaultValue: "auto",
    },
    {
      key: "customSiteUrl",
      type: "text",
      label: "Custom Domain (Optional)",
      description: "Override https://animedekho.tv if the domain changes",
      placeholder: "https://animedekho.tv",
      defaultValue: "",
    },
  ];
};
