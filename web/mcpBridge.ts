import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import type { GraphPayload, SearchHit } from '../shared/types';

export interface HostCaps {
  connected: boolean;
  serverTools: boolean;
  message: boolean;
  updateModelContext: boolean;
  theme: 'dark' | 'light';
}

export interface BridgeHandlers {
  onGraphData: (payload: GraphPayload) => void;
  onThemeChange: (theme: 'dark' | 'light') => void;
  onCapabilities: (caps: HostCaps) => void;
}

class MemoryAtlasBridge {
  private app: App | null = null;
  private connected = false;

  public async connect(handlers: BridgeHandlers): Promise<HostCaps> {
    const app = new App({ name: 'Memory Atlas', version: '1.0.0' }, {});
    this.app = app;

    app.ontoolresult = (result: unknown) => {
      const r = result as { structuredContent?: Record<string, unknown> } | null;
      const sc = r?.structuredContent;
      if (!sc) return;
      if (sc.deferredFetch) {
        void this.fetchGraph().then((g) => {
          if (g) {
            handlers.onGraphData({
              ...g,
              initialFocus: sc.initialFocus as string | undefined,
              initialView: sc.initialView as '3d' | '2d' | 'analytics' | undefined,
              initialQuery: sc.initialQuery as string | undefined,
            });
          }
        });
      } else if (Array.isArray(sc.entities) && Array.isArray(sc.relations)) {
        handlers.onGraphData(sc as unknown as GraphPayload);
      }
    };

    app.onhostcontextchanged = (ctx) => {
      if (!ctx) return;
      if (ctx.theme) {
        applyDocumentTheme(ctx.theme);
        handlers.onThemeChange(ctx.theme === 'light' ? 'light' : 'dark');
      }
      if (ctx.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
    };

    try {
      await app.connect();
      this.connected = true;
      const ctx = app.getHostContext();
      const theme: 'dark' | 'light' = ctx?.theme === 'light' ? 'light' : 'dark';
      if (ctx?.theme) applyDocumentTheme(ctx.theme);
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

      const rawCaps = (app.getHostCapabilities() ?? {}) as Record<string, unknown>;
      const caps: HostCaps = {
        connected: true,
        serverTools: Boolean(rawCaps.serverTools ?? true),
        message: Boolean(rawCaps.message),
        updateModelContext: Boolean(rawCaps.updateModelContext),
        theme,
      };
      handlers.onCapabilities(caps);
      handlers.onThemeChange(theme);
      return caps;
    } catch {
      this.connected = false;
      const fallbackCaps: HostCaps = {
        connected: false,
        serverTools: false,
        message: false,
        updateModelContext: false,
        theme: 'dark',
      };
      handlers.onCapabilities(fallbackCaps);
      return fallbackCaps;
    }
  }

  public async callTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<T | null> {
    if (!this.app || !this.connected) return null;
    const res = (await this.app.callServerTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: T;
      content?: { type: string; text?: string }[];
    };
    if (res?.isError) {
      const msg = res.content?.map((c) => c.text).join('\n') || 'Server tool failed';
      throw new Error(msg);
    }
    return res?.structuredContent ?? null;
  }

  public async fetchGraph(): Promise<GraphPayload | null> {
    return this.callTool<GraphPayload>('app_get_graph', {});
  }

  public async hybridSearch(query: string): Promise<SearchHit[]> {
    const res = await this.callTool<{ hits: SearchHit[] }>('app_hybrid_search', { query, limit: 15 });
    return res?.hits ?? [];
  }

  public async attachToModelContext(text: string): Promise<boolean> {
    if (!this.app || !this.connected) return false;
    await this.app.updateModelContext({
      content: [{ type: 'text', text }],
    });
    return true;
  }

  public async sendMessageToChat(text: string): Promise<boolean> {
    if (!this.app || !this.connected) return false;
    await this.app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
    });
    return true;
  }

  public async openWorkspaceFileInAuxPane(filePath: string): Promise<boolean> {
    if (!this.app || !this.connected || !filePath) return false;
    const normalized = filePath.replace(/\\/g, '/');
    const uri = normalized.startsWith('file://')
      ? normalized
      : normalized.startsWith('/')
        ? `file://${normalized}`
        : `file:///${normalized}`;
    try {
      const reqFn = this.app.request.bind(this.app) as (
        req: { method: string; params?: Record<string, unknown> },
        schema: z.ZodTypeAny
      ) => Promise<{ isError?: boolean }>;
      const result = await reqFn(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        },
        z.object({ isError: z.boolean().optional() }).passthrough()
      );
      return !result.isError;
    } catch {
      return false;
    }
  }
}

export const mcpBridge = new MemoryAtlasBridge();
