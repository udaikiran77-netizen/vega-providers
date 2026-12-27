import { ProviderContext, SettingsField } from "../types";

export const getSettingsSchema = async function ({
  providerContext,
}: {
  providerContext: ProviderContext;
}): Promise<SettingsField[]> {
  void providerContext;
  return [
    {
      key: "includeDrm",
      type: "toggle",
      label: "Include ClearKey DRM Streams",
      description: "Enable inline ClearKey DASH streams (Android / Android TV DRM-capable Vega build)",
      defaultValue: true,
    },
  ];
};
