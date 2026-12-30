declare const __SAVEDUE_TARGET_ORIGIN__: string;

declare namespace chrome {
  namespace runtime {
    interface LastError {
      message?: string;
    }
    const lastError: LastError | undefined;
    interface InstalledDetails {
      reason: "install" | "update" | "chrome_update" | "shared_module_update";
      previousVersion?: string;
    }
    const onInstalled: {
      addListener(callback: (details: InstalledDetails) => void): void;
    };
  }

  namespace tabs {
    interface Tab {
      id?: number;
      url?: string;
      title?: string;
      active?: boolean;
      windowId?: number;
    }
    interface QueryInfo {
      active?: boolean;
      currentWindow?: boolean;
    }
    interface CreateProperties {
      url?: string;
      active?: boolean;
    }
    function query(queryInfo: QueryInfo): Promise<Tab[]>;
    function create(createProperties: CreateProperties): Promise<Tab>;
  }

  namespace windows {
    interface Window {
      id?: number;
    }
    interface CreateData {
      url?: string;
      type?: "normal" | "popup" | "panel";
      width?: number;
      height?: number;
      focused?: boolean;
    }
    function create(createData?: CreateData): Promise<Window>;
  }

  namespace contextMenus {
    type ContextType = "page" | "link" | "selection" | "image" | "all";
    interface CreateProperties {
      id: string;
      title: string;
      contexts: ContextType[];
      documentUrlPatterns?: string[];
      targetUrlPatterns?: string[];
    }
    interface OnClickData {
      menuItemId: string | number;
      linkUrl?: string;
      pageUrl?: string;
    }
    function create(createProperties: CreateProperties, callback?: () => void): number | string;
    function removeAll(callback?: () => void): void;
    const onClicked: {
      addListener(callback: (info: OnClickData, tab?: tabs.Tab) => void): void;
    };
  }
}
