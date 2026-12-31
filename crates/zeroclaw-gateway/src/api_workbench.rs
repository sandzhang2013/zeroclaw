//! Workbench homepage catalog.
//!
//! `GET /api/workbench/home` — any authenticated workbench user, locale-resolved.
//! `GET`/`PUT /api/workbench/home/catalog` — ops nested editor (both locales).
//! Canonical storage remains `workbench.home.caps`.

use axum::extract::{Json, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use serde::{Deserialize, Serialize};
use zeroclaw_config::schema::Config;
use zeroclaw_config::workbench::{
    caps_to_edit_catalog, edit_catalog_to_caps, resolve_home_catalog, HomeTabEdit,
};

use super::api_config::persist_and_swap;
use super::AppState;
use crate::principal_gate::{authorize_config_write, ConfigWriteSet, RequestPrincipal};

#[derive(Debug, Deserialize)]
pub struct HomeQuery {
    #[serde(default)]
    pub locale: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct HomeCatalogPut {
    #[serde(default)]
    pub tabs: Vec<HomeTabEdit>,
}

/// GET /api/workbench/home — resolved homepage tabs for the current locale.
pub async fn handle_workbench_home(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HomeQuery>,
) -> impl IntoResponse {
    if let Err(e) = crate::trusted_proxy::require_user_principal(&state, &headers) {
        return e.into_response();
    }

    let config = state.config.read();
    let locale = query
        .locale
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            config
                .locale
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "zh".to_string());
    let catalog = resolve_home_catalog(&config.workbench.home.caps, &locale);
    (StatusCode::OK, axum::Json(catalog)).into_response()
}

/// GET /api/workbench/home/catalog — nested bilingual catalog for the ops editor.
pub async fn handle_workbench_home_catalog_get(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(e) = crate::trusted_proxy::require_ops_auth(&state, &headers) {
        return e.into_response();
    }
    let caps = state.config.read().workbench.home.caps.clone();
    (StatusCode::OK, axum::Json(caps_to_edit_catalog(&caps))).into_response()
}

/// PUT /api/workbench/home/catalog — replace stored caps from the nested editor.
pub async fn handle_workbench_home_catalog_put(
    State(state): State<AppState>,
    principal: RequestPrincipal,
    headers: HeaderMap,
    Json(body): Json<HomeCatalogPut>,
) -> impl IntoResponse {
    if let Err(e) = crate::trusted_proxy::require_ops_auth(&state, &headers) {
        return e.into_response();
    }
    let caps = match edit_catalog_to_caps(&body.tabs) {
        Ok(caps) => caps,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({ "error": e.to_string() })),
            )
                .into_response();
        }
    };

    let _cfg_guard = match state.begin_config_commit().await {
        Ok(commit) => commit,
        Err(e) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                axum::Json(serde_json::json!({
                    "error": format!("config commit refused without any change: {e}")
                })),
            )
                .into_response();
        }
    };
    let before = _cfg_guard.current_config();
    let mut working = before.clone();
    working.workbench.home.caps = caps.clone();
    working.mark_dirty("workbench.home.caps");
    let authorization = match authorize_config_write(
        &principal,
        ConfigWriteSet::by_effect(&before, &working, ["workbench.home.caps"]),
        &_cfg_guard,
    ) {
        Ok(authorization) => authorization,
        Err(denied) => return denied.into_response(),
    };
    if let Err(response) = persist_and_swap(&state, authorization, working, _cfg_guard).await {
        return response;
    }
    (StatusCode::OK, axum::Json(caps_to_edit_catalog(&caps))).into_response()
}

#[derive(Debug, Deserialize)]
pub struct WorkbenchModelQuery {
    #[serde(default)]
    pub agent: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct WorkbenchModelPut {
    pub agent: String,
    pub model_provider: String,
}

#[derive(Debug, Serialize)]
struct WorkbenchModelChoice {
    #[serde(rename = "ref")]
    provider_ref: String,
    label: String,
}

#[derive(Debug, Serialize)]
struct WorkbenchModelsResponse {
    current: Option<String>,
    models: Vec<WorkbenchModelChoice>,
}

fn configured_model_choices(config: &Config) -> Vec<WorkbenchModelChoice> {
    let mut models: Vec<WorkbenchModelChoice> = config
        .providers
        .models
        .iter_entries()
        .map(|(family, alias, provider)| {
            let provider_ref = format!("{family}.{alias}");
            let label = provider
                .model
                .as_deref()
                .map(str::trim)
                .filter(|model| !model.is_empty())
                .unwrap_or(provider_ref.as_str())
                .to_string();
            WorkbenchModelChoice {
                provider_ref,
                label,
            }
        })
        .collect();
    models.sort_by(|left, right| left.provider_ref.cmp(&right.provider_ref));
    models
}

fn workbench_models_body(config: &Config, agent: &str) -> Option<WorkbenchModelsResponse> {
    let configured = config.agent(agent)?;
    let current = configured.model_provider.as_str().trim();
    Some(WorkbenchModelsResponse {
        current: (!current.is_empty()).then(|| current.to_string()),
        models: configured_model_choices(config),
    })
}

fn model_error(status: StatusCode, message: &str) -> axum::response::Response {
    (status, axum::Json(serde_json::json!({ "error": message }))).into_response()
}

/// GET /api/workbench/models — configured provider refs for any workbench user.
pub async fn handle_workbench_models_get(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<WorkbenchModelQuery>,
) -> impl IntoResponse {
    if let Err(e) = crate::trusted_proxy::require_user_principal(&state, &headers) {
        return e.into_response();
    }
    let Some(agent) = query
        .agent
        .as_deref()
        .map(str::trim)
        .filter(|alias| !alias.is_empty())
    else {
        return model_error(StatusCode::BAD_REQUEST, "agent is required");
    };
    let config = state.config.read();
    match workbench_models_body(&config, agent) {
        Some(body) => (StatusCode::OK, axum::Json(body)).into_response(),
        None => model_error(StatusCode::NOT_FOUND, "unknown agent"),
    }
}

/// PUT /api/workbench/models — any workbench user may point one agent at a
/// configured provider ref. The write stays on `agents.<alias>.model_provider`.
pub async fn handle_workbench_models_put(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<WorkbenchModelPut>,
) -> impl IntoResponse {
    if let Err(e) = crate::trusted_proxy::require_user_principal(&state, &headers) {
        return e.into_response();
    }
    let agent = body.agent.trim();
    let model_provider = body.model_provider.trim();
    if agent.is_empty() || model_provider.is_empty() {
        return model_error(
            StatusCode::BAD_REQUEST,
            "agent and model_provider are required",
        );
    }
    if agent.contains('.') {
        return model_error(StatusCode::BAD_REQUEST, "unknown agent");
    }

    let _cfg_guard = match state.begin_config_commit().await {
        Ok(commit) => commit,
        Err(e) => {
            return model_error(
                StatusCode::SERVICE_UNAVAILABLE,
                &format!("config commit refused without any change: {e}"),
            );
        }
    };
    let before = _cfg_guard.current_config();
    if before.agent(agent).is_none() {
        return model_error(StatusCode::NOT_FOUND, "unknown agent");
    }
    let known = configured_model_choices(&before)
        .iter()
        .any(|choice| choice.provider_ref == model_provider);
    if !known {
        return model_error(StatusCode::BAD_REQUEST, "unknown model_provider");
    }

    let path = format!("agents.{agent}.model_provider");
    let mut working = before.clone();
    if let Err(e) = working.set_prop_persistent(&path, model_provider) {
        return model_error(StatusCode::BAD_REQUEST, &e.to_string());
    }
    let authorization = match authorize_config_write(
        &None,
        ConfigWriteSet::by_effect(&before, &working, [path.as_str()]),
        &_cfg_guard,
    ) {
        Ok(authorization) => authorization,
        Err(denied) => return denied.into_response(),
    };
    if let Err(response) = persist_and_swap(&state, authorization, working, _cfg_guard).await {
        return response;
    }
    let config = state.config.read();
    match workbench_models_body(&config, agent) {
        Some(body) => (StatusCode::OK, axum::Json(body)).into_response(),
        None => model_error(StatusCode::NOT_FOUND, "unknown agent"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_state;
    use axum::http::HeaderValue;
    use http_body_util::BodyExt;
    use zeroclaw_config::workbench::WorkbenchHomeCap;
    use zeroclaw_runtime::security::pairing::PairingGuard;

    fn pairing_on_bff_state(tmp: &tempfile::TempDir) -> AppState {
        let mut config = zeroclaw_config::schema::Config {
            data_dir: tmp.path().join("data"),
            config_path: tmp.path().join("config.toml"),
            ..zeroclaw_config::schema::Config::default()
        };
        config.gateway.trusted_proxy = true;
        config.gateway.trusted_proxy_secret = Some("s3cret".into());
        let mut state = test_state(config);
        state.pairing = std::sync::Arc::new(PairingGuard::new(
            true,
            &[],
            zeroclaw_config::pairing::PairingCodePolicy::default(),
        ));
        state
    }

    fn bff_headers(user: &str, role: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert("x-auth-secret", HeaderValue::from_static("s3cret"));
        h.insert("x-user-id", HeaderValue::from_str(user).unwrap());
        h.insert(
            "x-user-role",
            HeaderValue::from_bytes(role.as_bytes()).unwrap(),
        );
        h
    }

    async fn body_json(response: axum::response::Response) -> serde_json::Value {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn home_accepts_bff_normal_user() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        let response = handle_workbench_home(
            State(state),
            bff_headers("alice", "普通用户"),
            Query(HomeQuery {
                locale: Some("zh".into()),
            }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let json = body_json(response).await;
        assert_eq!(json["tabs"][0]["label"], "监测分析");
        assert_eq!(json["tabs"].as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn home_rejects_missing_identity() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        let response = handle_workbench_home(
            State(state),
            HeaderMap::new(),
            Query(HomeQuery { locale: None }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn home_empty_caps_fall_back_to_builtin() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        state.publish_test_config(|config| config.workbench.home.caps.clear());
        let response = handle_workbench_home(
            State(state),
            bff_headers("alice", "普通用户"),
            Query(HomeQuery {
                locale: Some("zh".into()),
            }),
        )
        .await
        .into_response();
        let json = body_json(response).await;
        assert_eq!(json["source"], "builtin");
        assert_eq!(json["tabs"][0]["caps"][0]["label"], "疫情概况");
        assert_eq!(
            json["tabs"][0]["caps"][0]["prompts"][0]["text"],
            "帮我查询并概述近期全省传染病疫情情况。"
        );
    }

    #[tokio::test]
    async fn home_uses_configured_caps() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        state.publish_test_config(|config| {
            config.workbench.home.caps = vec![WorkbenchHomeCap {
                id: "hello".into(),
                tab: "query".into(),
                tab_label_zh: "问数".into(),
                icon: "search".into(),
                kind: "chat".into(),
                label_zh: "问好".into(),
                prompt_zh: "你好".into(),
                ..Default::default()
            }];
        });
        let response = handle_workbench_home(
            State(state),
            bff_headers("alice", "普通用户"),
            Query(HomeQuery {
                locale: Some("zh".into()),
            }),
        )
        .await
        .into_response();
        let json = body_json(response).await;
        assert_eq!(json["source"], "config");
        assert_eq!(json["tabs"].as_array().unwrap().len(), 1);
        assert_eq!(json["tabs"][0]["label"], "问数");
        assert_eq!(json["tabs"][0]["caps"][0]["prompts"][0]["text"], "你好");
    }

    #[tokio::test]
    async fn catalog_get_is_ops_only() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        let denied = handle_workbench_home_catalog_get(
            State(state.clone()),
            bff_headers("alice", "普通用户"),
        )
        .await
        .into_response();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);

        let ok = handle_workbench_home_catalog_get(State(state), bff_headers("ops", "管理员"))
            .await
            .into_response();
        assert_eq!(ok.status(), StatusCode::OK);
        let json = body_json(ok).await;
        assert_eq!(json["tabs"][0]["label_zh"], "监测分析");
        assert_eq!(json["tabs"][0]["caps"][0]["label_zh"], "疫情概况");
    }

    #[tokio::test]
    async fn catalog_put_writes_nested_caps() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        let body = HomeCatalogPut {
            tabs: vec![zeroclaw_config::workbench::HomeTabEdit {
                id: "query".into(),
                label_zh: "问数".into(),
                label_en: "Ask".into(),
                caps: vec![zeroclaw_config::workbench::HomeCapEdit {
                    id: "hello".into(),
                    icon: "search".into(),
                    kind: "chat".into(),
                    label_zh: "问好".into(),
                    prompts: vec![zeroclaw_config::workbench::HomePromptEdit {
                        id: "hello_p1".into(),
                        text_zh: "你好".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                }],
            }],
        };
        let response = handle_workbench_home_catalog_put(
            State(state.clone()),
            None,
            bff_headers("ops", "管理员"),
            Json(body),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let json = body_json(response).await;
        assert_eq!(json["source"], "config");
        assert_eq!(json["tabs"][0]["label_zh"], "问数");
        assert_eq!(json["tabs"][0]["caps"][0]["prompts"][0]["text_zh"], "你好");
        assert_eq!(state.config.read().workbench.home.caps[0].id, "hello");
        assert_eq!(
            state.config.read().workbench.home.caps[0].prompts[0].text_zh,
            "你好"
        );
    }

    #[tokio::test]
    async fn catalog_put_empty_resets_to_builtin() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        state.publish_test_config(|config| {
            config.workbench.home.caps = vec![WorkbenchHomeCap {
                id: "hello".into(),
                tab: "query".into(),
                label_zh: "问好".into(),
                prompt_zh: "你好".into(),
                ..Default::default()
            }];
        });
        let response = handle_workbench_home_catalog_put(
            State(state.clone()),
            None,
            bff_headers("ops", "管理员"),
            Json(HomeCatalogPut { tabs: vec![] }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(state.config.read().workbench.home.caps.is_empty());
        let json = body_json(response).await;
        assert_eq!(json["source"], "builtin");
    }

    fn seed_two_models(state: &AppState) {
        state.publish_test_config(|config| {
            let mut first = zeroclaw_config::schema::OpenRouterModelProviderConfig::default();
            first.base.model = Some("model-a".into());
            let mut second = zeroclaw_config::schema::OpenRouterModelProviderConfig::default();
            second.base.model = Some("model-b".into());
            config
                .providers
                .models
                .openrouter
                .insert("alpha".into(), first);
            config
                .providers
                .models
                .openrouter
                .insert("beta".into(), second);
            config.risk_profiles.insert(
                "test-profile".into(),
                zeroclaw_config::schema::RiskProfileConfig::default(),
            );
            config.agents.insert(
                "desk".into(),
                zeroclaw_config::schema::AliasedAgentConfig {
                    model_provider: "openrouter.alpha".into(),
                    risk_profile: "test-profile".into(),
                    ..Default::default()
                },
            );
        });
    }

    #[tokio::test]
    async fn models_list_accepts_normal_user() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        seed_two_models(&state);
        let response = handle_workbench_models_get(
            State(state),
            bff_headers("alice", "普通用户"),
            Query(WorkbenchModelQuery {
                agent: Some("desk".into()),
            }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let json = body_json(response).await;
        assert_eq!(json["current"], "openrouter.alpha");
        let refs: Vec<&str> = json["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["ref"].as_str().unwrap())
            .collect();
        assert!(refs.contains(&"openrouter.alpha"));
        assert!(refs.contains(&"openrouter.beta"));
        assert_eq!(json["models"][0]["label"], "model-a");
    }

    #[tokio::test]
    async fn models_put_lets_normal_user_switch() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        seed_two_models(&state);
        let response = handle_workbench_models_put(
            State(state.clone()),
            bff_headers("alice", "普通用户"),
            Json(WorkbenchModelPut {
                agent: "desk".into(),
                model_provider: "openrouter.beta".into(),
            }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let json = body_json(response).await;
        assert_eq!(json["current"], "openrouter.beta");
        assert_eq!(
            state
                .config
                .read()
                .agent("desk")
                .unwrap()
                .model_provider
                .as_str(),
            "openrouter.beta"
        );
    }

    #[tokio::test]
    async fn models_reject_missing_identity_and_unknown_provider() {
        let tmp = tempfile::TempDir::new().unwrap();
        let state = pairing_on_bff_state(&tmp);
        seed_two_models(&state);
        let missing = handle_workbench_models_get(
            State(state.clone()),
            HeaderMap::new(),
            Query(WorkbenchModelQuery {
                agent: Some("desk".into()),
            }),
        )
        .await
        .into_response();
        assert_eq!(missing.status(), StatusCode::UNAUTHORIZED);

        let unknown = handle_workbench_models_put(
            State(state),
            bff_headers("alice", "普通用户"),
            Json(WorkbenchModelPut {
                agent: "desk".into(),
                model_provider: "openrouter.missing".into(),
            }),
        )
        .await
        .into_response();
        assert_eq!(unknown.status(), StatusCode::BAD_REQUEST);
    }
}
