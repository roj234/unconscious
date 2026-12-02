import {PluginOption, UserConfig} from "vite";

export type Config = {
    useRecommendedBuildConfig?: boolean;
    removeViteModuleLoader?: boolean;
    inlinePattern?: string[];
    deleteInlinedFiles?: boolean;
    overrideConfig?: Partial<UserConfig>;
};
export declare function viteSingleFile(Config): PluginOption;
