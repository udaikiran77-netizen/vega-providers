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
      description: "Choose which streaming/download host to list first",
      options: [
        { label: "Auto (LuluStream HLS first)", value: "auto" },
        { label: "LuluStream (Multi-Audio HLS)", value: "lulustream" },
        { label: "PixelDrain (GDFlix MKV)", value: "pixeldrain" },
        { label: "GoogleDrive (Direct)", value: "gdrive" },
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
        { label: "576p SDTV", value: "576" },
        { label: "480p SD", value: "480" },
      ],
      defaultValue: "auto",
    },
    {
      key: "customSiteUrl",
      type: "text",
      label: "Custom Domain (Optional)",
      description: "Override https://www.atozcartoonist.com if the domain changes",
      placeholder: "https://www.atozcartoonist.com",
      defaultValue: "",
    },
  ];
};
