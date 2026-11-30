import React, { useEffect, useState } from 'react';
import { Activity, CheckCircle2, Shield, X, XCircle, Zap } from 'lucide-react';
import type { GateProvider, GatePublicConfig, GateTestResult } from '../../shared/types';
import { CleanSelect } from './CleanSelect';

interface GateConfigModalProps {
  config: GatePublicConfig;
  projects: string[];
  onClose: () => void;
  onSave: (patch: Record<string, unknown>) => Promise<void>;
  onTest: (draft: Record<string, unknown>) => Promise<GateTestResult | null>;
}

const PRESETS: {
  id: string;
  label: string;
  desc: string;
  provider: GateProvider;
  baseUrl: string;
  model: string;
  rerankThreshold?: number;
}[] = [
  {
    id: 'local_bge',
    label: '⚡ 本地 BGE-Reranker (推荐)',
    desc: '0 元离线中文 SOTA，本机 ONNX INT8，数据 100% 不出本机',
    provider: 'rerank',
    baseUrl: 'http://127.0.0.1:8788/v1/rerank',
    model: 'bge-reranker-base-int8',
    rerankThreshold: 0.55,
  },
  {
    id: 'local_only',
    label: '纯本地四项优化',
    desc: '零外部进程，已含跳过 rule + 停用词 + 冷却去重 + 短句短路',
    provider: 'off',
    baseUrl: 'http://127.0.0.1:8788/v1/rerank',
    model: 'bge-reranker-base-int8',
  },
  {
    id: 'siliconflow_rerank',
    label: '硅基流动 BGE-Reranker',
    desc: '国内微信/支付宝直充，标准 /v1/rerank 云端重排',
    provider: 'rerank',
    baseUrl: 'https://api.siliconflow.cn/v1/rerank',
    model: 'BAAI/bge-reranker-v2-m3',
    rerankThreshold: 0.5,
  },
  {
    id: 'typesafe_jev',
    label: 'TypeSafe Jev 原版',
    desc: '官方 System-One 端点 ($0.042/M 输入)',
    provider: 'systemone',
    baseUrl: 'https://api.typesafe.ai/v1/systemone',
    model: 'jev-latest',
  },
  {
    id: 'zhipu',
    label: '国内智谱 GLM-4-Flash',
    desc: '极速低价/免费额度，OpenAI JSON 门控',
    provider: 'openai_json',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    model: 'glm-4-flash',
  },
];

export const GateConfigModal: React.FC<GateConfigModalProps> = ({
  config,
  projects,
  onClose,
  onSave,
  onTest,
}) => {
  const [provider, setProvider] = useState<GateProvider>(config.provider);
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState(config.timeoutMs);
  const [rerankThreshold, setRerankThreshold] = useState(config.rerankThreshold ?? 0.55);
  const [skipRuleNodes, setSkipRuleNodes] = useState(config.skipRuleNodes);
  const [cooldownTurns, setCooldownTurns] = useState(config.cooldownTurns);
  const [autoLinkOnWrite, setAutoLinkOnWrite] = useState(config.autoLinkOnWrite);
  const [disabledProjects, setDisabledProjects] = useState<string[]>(config.disabledProjects);

  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<GateTestResult | null>(null);

  useEffect(() => {
    setProvider(config.provider);
    setBaseUrl(config.baseUrl);
    setModel(config.model);
    setTimeoutMs(config.timeoutMs);
    setRerankThreshold(config.rerankThreshold ?? 0.55);
    setSkipRuleNodes(config.skipRuleNodes);
    setCooldownTurns(config.cooldownTurns);
    setAutoLinkOnWrite(config.autoLinkOnWrite);
    setDisabledProjects(config.disabledProjects);
  }, [config]);

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setProvider(p.provider);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    if (p.rerankThreshold !== undefined) setRerankThreshold(p.rerankThreshold);
    setTestResult(null);
  };

  const toggleDisabledProject = (proj: string) => {
    setDisabledProjects((prev) =>
      prev.includes(proj) ? prev.filter((x) => x !== proj) : [...prev, proj]
    );
  };

  const buildPayload = () => ({
    provider,
    baseUrl: baseUrl.trim(),
    model: model.trim(),
    apiKey: clearKey ? '' : apiKey.trim() ? apiKey.trim() : '__KEEP__',
    timeoutMs,
    rerankThreshold,
    skipRuleNodes,
    cooldownTurns,
    autoLinkOnWrite,
    disabledProjects,
  });

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await onTest(buildPayload());
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onSave(buildPayload());
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ma-modal-backdrop" onClick={onClose}>
      <form
        className="ma-modal"
        style={{ width: 580 }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSave}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Zap size={16} color="#38bdf8" />
            <strong>记忆召回精排门控引擎（BGE-Reranker / Jev / 国内 API）</strong>
          </div>
          <button type="button" className="ma-btn ma-btn-icon" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        {/* Presets */}
        <div className="ma-form-row">
          <label>快捷预设（一键填充参数）</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {PRESETS.map((p) => {
              const active = provider === p.provider && (p.provider === 'off' || baseUrl === p.baseUrl);
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`ma-btn ${active ? 'ma-btn-primary' : ''}`}
                  style={{ height: 27, fontSize: 11 }}
                  title={p.desc}
                  onClick={() => applyPreset(p)}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Core Hard Optimizations */}
        <div className="ma-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="ma-section-title" style={{ marginBottom: 0 }}>
            <span>本地零延迟硬优化（全模式生效）</span>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={skipRuleNodes}
              onChange={(e) => setSkipRuleNodes(e.target.checked)}
            />
            <span>跳过已常驻加载的全局规则 (`rule`) 节点，避免重复占用召回槽位</span>
          </label>
          <div className="ma-form-grid">
            <div className="ma-form-row">
              <label>同会话重复冷却轮数 ({cooldownTurns} 轮)</label>
              <input
                type="number"
                className="ma-input"
                min={0}
                max={20}
                value={cooldownTurns}
                onChange={(e) => setCooldownTurns(Number(e.target.value))}
              />
            </div>
            <div className="ma-form-row">
              <label>门控超时回退阈值 (ms)</label>
              <input
                type="number"
                className="ma-input"
                min={300}
                max={8000}
                step={100}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
              />
            </div>
          </div>
        </div>

        {/* External / Local Rerank & System-One Settings */}
        <div className="ma-form-grid">
          <div className="ma-form-row">
            <label>精排协议模式</label>
            <CleanSelect
              value={provider}
              onChange={(v) => setProvider(v as GateProvider)}
              minMenuWidth={280}
              options={[
                { value: 'rerank', label: '标准 Cross-Encoder 重排 (/v1/rerank)', dot: '#34d399', hint: 'BGE / 硅基' },
                { value: 'off', label: '仅本地增强检索 (off)', dot: '#94a3b8' },
                { value: 'systemone', label: 'System-One 原生 (/v1/systemone)', dot: '#38bdf8', hint: 'Jev' },
                { value: 'openai_json', label: 'OpenAI JSON 门控', dot: '#a78bfa', hint: '智谱/百炼' },
              ]}
            />
          </div>
          <div className="ma-form-row">
            <label>模型名称</label>
            <input
              className="ma-input"
              disabled={provider === 'off'}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="bge-reranker-base-int8"
            />
          </div>
        </div>

        {provider !== 'off' && (
          <>
            <div className="ma-form-row">
              <label>端点 URL</label>
              <input
                className="ma-input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:8788/v1/rerank"
              />
            </div>

            {provider === 'rerank' && (
              <div className="ma-form-row">
                <label>相关性放行阈值 ({rerankThreshold.toFixed(2)} — 越高越严格，推荐 0.50～0.65)</label>
                <input
                  type="range"
                  min={0.15}
                  max={0.92}
                  step={0.05}
                  value={rerankThreshold}
                  onChange={(e) => setRerankThreshold(Number(e.target.value))}
                />
              </div>
            )}

            <div className="ma-form-row">
              <label>
                API Key（本机 127.0.0.1 留空即可；仅存本地 plugin_data，绝不发给对话模型）
                {config.hasApiKey && !clearKey ? ` · 已保存 ${config.apiKeyMasked}` : ''}
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="password"
                  className="ma-input"
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    setClearKey(false);
                  }}
                  placeholder={config.hasApiKey ? '留空表示沿用已保存的 Key' : '本地服务无需填写'}
                />
                {config.hasApiKey && (
                  <button
                    type="button"
                    className="ma-btn ma-btn-danger"
                    onClick={() => {
                      setApiKey('');
                      setClearKey(true);
                    }}
                  >
                    清除
                  </button>
                )}
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={autoLinkOnWrite}
                onChange={(e) => setAutoLinkOnWrite(e.target.checked)}
              />
              <span>写入新记忆时自动推断与既有节点的关联关系边</span>
            </label>

            {projects.filter((p) => p !== '__global__').length > 0 && (
              <div className="ma-form-row">
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Shield size={11} /> 涉密项目隐私隔离（勾选后永不发往外部云端，本地 BGE 不受限）
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {projects
                    .filter((p) => p !== '__global__')
                    .map((proj) => {
                      const blocked = disabledProjects.includes(proj);
                      return (
                        <button
                          key={proj}
                          type="button"
                          className={`ma-chip ${blocked ? 'active' : ''}`}
                          style={{
                            borderColor: blocked ? '#f87171' : 'var(--ma-border)',
                            color: blocked ? '#fca5a5' : undefined,
                          }}
                          onClick={() => toggleDisabledProject(proj)}
                        >
                          {blocked ? '🔒 ' : ''}
                          {proj}
                        </button>
                      );
                    })}
                </div>
              </div>
            )}
          </>
        )}

        {testResult && (
          <div
            className="ma-card"
            style={{
              borderColor: testResult.ok ? 'rgba(52,211,153,0.45)' : 'rgba(248,113,113,0.45)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
            }}
          >
            {testResult.ok ? (
              <CheckCircle2 size={16} color="#34d399" style={{ flexShrink: 0, marginTop: 2 }} />
            ) : (
              <XCircle size={16} color="#f87171" style={{ flexShrink: 0, marginTop: 2 }} />
            )}
            <div style={{ fontSize: 12, lineHeight: 1.5 }}>
              <div style={{ fontWeight: 600 }}>{testResult.summary}</div>
              {testResult.error && (
                <div style={{ color: '#fca5a5', fontFamily: 'var(--ma-mono)', fontSize: 11 }}>
                  {testResult.error}
                </div>
              )}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="ma-btn"
            disabled={testing}
            onClick={() => void handleTest()}
          >
            <Activity size={13} className={testing ? 'ma-spin' : ''} />
            {testing ? '正在测速与中文精排验证…' : '一键测速与中文校验'}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="ma-btn" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="ma-btn ma-btn-primary" disabled={busy}>
              保存配置
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
