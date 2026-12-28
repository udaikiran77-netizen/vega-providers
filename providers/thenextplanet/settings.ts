import { ProviderContext, SettingsField } from "../types";

export const getSettingsSchema = async function ({
  providerContext,
}: {
  providerContext: ProviderContext;
}): Promise<SettingsField[]> {
  void providerContext;
  return [
    {
      key: "preferredServer",
      type: "select",
      label: "Preferred Server",
      description: "Prioritize streams from this host when available",
      options: [
        { label: "Auto (VidHide HLS first)", value: "auto" },
        { label: "VidHide", value: "vidhide" },
        { label: "VoeStream", value: "voe" },
      ],
      defaultValue: "auto",
    },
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
      key: "customSiteUrl",
      type: "text",
      label: "Custom Domain (Optional)",
      description: "Override https://www.thenextplanet-official.autos if the domain changes",
      placeholder: "https://www.thenextplanet-official.autos",
      defaultValue: "",
    },
  ];
};
