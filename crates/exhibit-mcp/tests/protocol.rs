//! The server over a real temporary library, spoken to through rmcp's own client.

use exhibit_core::Library;
use exhibit_core::secrets::MemorySecrets;
use exhibit_core::tools::Env;
use exhibit_core::volume::Volumes;
use exhibit_mcp::Exhibit;
use rmcp::ServiceExt;
use rmcp::model::{CallToolRequestParams, CallToolResult};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

struct Drive(PathBuf);

impl Volumes for Drive {
    fn id_of(&self, path: &Path) -> Option<String> {
        path.starts_with(&self.0).then(|| "VOL1".to_string())
    }
    fn find(&self, volume_id: &str) -> Option<PathBuf> {
        (volume_id == "VOL1").then(|| self.0.clone())
    }
}

fn never() -> exhibit_core::Result<Library> {
    unreachable!("no play in these tests")
}

/// Three films with files, one with keywords and a director, in a temporary library.
fn library() -> (tempfile::TempDir, tempfile::TempDir, Library) {
    let data = tempfile::tempdir().unwrap();
    let drive = tempfile::tempdir().unwrap();
    let media = drive.path().join("media");
    std::fs::create_dir_all(&media).unwrap();
    let lib = Library::open(
        data.path().to_path_buf(),
        Box::new(Drive(drive.path().to_path_buf())),
        Box::new(MemorySecrets::default()),
        Env::default(),
    )
    .unwrap();
    let src = lib.add_source(&media).unwrap().id;
    let c = exhibit_core::db::open(data.path()).unwrap();
    for (title, year, people, keywords) in [
        (
            "Heat",
            1995,
            r#"[{"name":"Michael Mann","role":"director"}]"#,
            vec!["heist", "los angeles"],
        ),
        (
            "Thief",
            1981,
            r#"[{"name":"Michael Mann","role":"director"}]"#,
            vec!["heist"],
        ),
        ("Amélie", 2001, "[]", vec!["paris"]),
    ] {
        c.execute(
            "INSERT INTO items(kind, title, year, people, genres, match_state, added_at) VALUES ('movie', ?1, ?2, ?3, '[\"Crime\"]', 'matched', 0)",
            (title, year, people),
        )
        .unwrap();
        let id = c.last_insert_rowid();
        c.execute(
            "INSERT INTO files(source_id, rel_path, item_id) VALUES (?1, ?2, ?3)",
            (src, format!("{title}.mkv"), id),
        )
        .unwrap();
        for k in keywords {
            c.execute(
                "INSERT INTO item_keywords(item_id, keyword) VALUES (?1, ?2)",
                (id, k),
            )
            .unwrap();
        }
    }
    (data, drive, lib)
}

fn text(r: &CallToolResult) -> String {
    r.content
        .first()
        .and_then(|c| c.as_text())
        .map(|t| t.text.clone())
        .unwrap_or_default()
}

#[tokio::test(flavor = "current_thread")]
async fn an_agent_explores_and_hangs_an_exhibition() {
    let (_data, _drive, lib) = library();
    let (server_io, client_io) = tokio::io::duplex(1 << 16);
    tokio::spawn(async move {
        Exhibit::new(lib, never)
            .serve(server_io)
            .await
            .unwrap()
            .waiting()
            .await
            .unwrap();
    });
    let client = ().serve(client_io).await.unwrap();
    let call = |name: &'static str, args: Value| {
        let client = &client;
        async move {
            client
                .call_tool(
                    CallToolRequestParams::new(name)
                        .with_arguments(args.as_object().unwrap().clone()),
                )
                .await
                .unwrap()
        }
    };

    let tools: Vec<String> = client
        .list_all_tools()
        .await
        .unwrap()
        .into_iter()
        .map(|t| t.name.to_string())
        .collect();
    for want in [
        "library_overview",
        "search_library",
        "get_work",
        "similar_works",
        "hang_exhibition",
        "play",
    ] {
        assert!(
            tools.contains(&want.to_string()),
            "{want} missing from {tools:?}"
        );
    }
    let prompts: Vec<String> = client
        .list_all_prompts()
        .await
        .unwrap()
        .into_iter()
        .map(|p| p.name.to_string())
        .collect();
    assert_eq!(prompts.len(), 7, "{prompts:?}");

    let overview: Value =
        serde_json::from_str(&text(&call("library_overview", json!({})).await)).unwrap();
    assert_eq!(overview["counts"]["movies"], 3);
    assert_eq!(overview["directors"][0], json!(["Michael Mann", 2]));
    assert_eq!(overview["keywords"][0], json!(["heist", 2]));

    let found: Value = serde_json::from_str(&text(
        &call(
            "search_library",
            json!({ "keywords": ["heist"], "sort": "year" }),
        )
        .await,
    ))
    .unwrap();
    let titles: Vec<&str> = found
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["title"].as_str().unwrap())
        .collect();
    // A year sort is newest first unless told otherwise.
    assert_eq!(titles, ["Heat", "Thief"]);
    // Brief records leave out what is false or empty.
    assert!(found[0].get("watched").is_none());
    let ids: Vec<i64> = found
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["id"].as_i64().unwrap())
        .collect();

    let made_up = call("hang_exhibition", json!({ "title": "Mann", "wall_text": "", "works": [{ "id": ids[0] }, { "id": ids[1] }, { "id": 9999 }] })).await;
    assert_eq!(made_up.is_error, Some(true));
    assert!(text(&made_up).contains("9999"));

    let all: Value = serde_json::from_str(&text(&call("search_library", json!({})).await)).unwrap();
    let works: Vec<Value> = all
        .as_array()
        .unwrap()
        .iter()
        .map(|w| json!({ "id": w["id"], "note": "here" }))
        .collect();
    let hung = call("hang_exhibition", json!({ "title": "Three films", "wall_text": "A test.", "works": works, "curator": "Claude" })).await;
    assert_eq!(hung.is_error, Some(false), "{}", text(&hung));
    let shown: Value =
        serde_json::from_str(&text(&call("list_exhibitions", json!({})).await)).unwrap();
    assert_eq!(shown[0]["title"], "Three films");
    assert_eq!(shown[0]["works"].as_array().unwrap().len(), 3);

    let one: Value =
        serde_json::from_str(&text(&call("get_work", json!({ "id": ids[0] })).await)).unwrap();
    assert_eq!(one["director"], json!(["Michael Mann"]));
    assert_eq!(one["keywords"].as_array().unwrap().len(), 2);
}

#[tokio::test(flavor = "current_thread")]
async fn a_chat_client_sees_exhibit_by_name_and_plays_through_the_window() {
    let (data, _drive, lib) = library();
    let dir = data.path().to_path_buf();
    let (server_io, client_io) = tokio::io::duplex(1 << 16);
    tokio::spawn(async move {
        Exhibit::new(lib, never)
            .serve(server_io)
            .await
            .unwrap()
            .waiting()
            .await
            .unwrap();
    });
    let client = ().serve(client_io).await.unwrap();

    // What Claude shows: the server's name and mark, and a plain title on every tool and prompt.
    let info = client.peer_info().unwrap().server_info.clone().unwrap();
    assert_eq!(info.title.as_deref(), Some("Exhibit"));
    assert!(
        info.icons
            .as_ref()
            .is_some_and(|i| i[0].src.starts_with("data:image/png;base64,"))
    );
    for t in client.list_all_tools().await.unwrap() {
        assert!(t.title.is_some(), "{} has no title", t.name);
    }
    for p in client.list_all_prompts().await.unwrap() {
        assert!(p.title.is_some(), "{} has no title", p.name);
    }

    // With the window open on this library, play goes to it and never starts mpv here.
    let presence = exhibit_core::handoff::announce(&dir).unwrap();
    let window = std::thread::spawn(move || {
        for _ in 0..200 {
            if let Some(r) = exhibit_core::handoff::take(&dir) {
                return Some(r);
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        None
    });
    let found: Value = serde_json::from_str(&text(
        &client
            .call_tool(
                CallToolRequestParams::new("search_library")
                    .with_arguments(json!({ "text": "Heat" }).as_object().unwrap().clone()),
            )
            .await
            .unwrap(),
    ))
    .unwrap();
    let heat = found[0]["id"].as_i64().unwrap();
    let played = client
        .call_tool(
            CallToolRequestParams::new("play").with_arguments(
                json!({ "id": heat, "resume": false })
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        )
        .await
        .unwrap();
    let played: Value = serde_json::from_str(&text(&played)).unwrap();
    assert_eq!(played["in"], "Exhibit's window", "{played}");
    let asked = window.join().unwrap().expect("the window was asked");
    assert_eq!((asked.id, asked.resume), (heat, false));
    drop(presence);

    // Picks hang on a wall in the chat: the tool names its view, the model reads a short list, and
    // the view gets each work's placard in the structured content.
    let tools = client.list_all_tools().await.unwrap();
    let show = tools.iter().find(|t| t.name == "show_works").unwrap();
    let meta = serde_json::to_value(&show.meta).unwrap();
    assert_eq!(meta["ui"]["resourceUri"], exhibit_mcp::wall::URI);
    let shown = client
        .call_tool(
            CallToolRequestParams::new("show_works").with_arguments(
                json!({ "title": "Tonight", "works": [{ "id": heat, "note": "Mann's L.A. at night." }] })
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        )
        .await
        .unwrap();
    let said: Value = serde_json::from_str(&text(&shown)).unwrap();
    assert_eq!(said["shown"][0], "Heat (1995)");
    let wall = shown.structured_content.unwrap();
    assert_eq!(wall["heading"], "Tonight");
    assert_eq!(wall["works"][0]["title"], "Heat");
    assert_eq!(wall["works"][0]["note"], "Mann's L.A. at night.");
    assert_eq!(wall["works"][0]["can_play"], true);
    let view = client
        .read_resource(rmcp::model::ReadResourceRequestParams::new(
            exhibit_mcp::wall::URI,
        ))
        .await
        .unwrap();
    let view = serde_json::to_value(&view).unwrap();
    assert_eq!(view["contents"][0]["mimeType"], exhibit_mcp::wall::MIME);
}

#[tokio::test(flavor = "current_thread")]
async fn a_curator_reads_the_moment_lights_home_and_sees_its_past_picks() {
    let (_data, _drive, lib) = library();
    let (server_io, client_io) = tokio::io::duplex(1 << 16);
    tokio::spawn(async move {
        Exhibit::new(lib, never)
            .serve(server_io)
            .await
            .unwrap()
            .waiting()
            .await
            .unwrap();
    });
    let client = ().serve(client_io).await.unwrap();
    let call = |name: &'static str, args: Value| {
        let client = &client;
        async move {
            let r = client
                .call_tool(
                    CallToolRequestParams::new(name)
                        .with_arguments(args.as_object().unwrap().clone()),
                )
                .await
                .unwrap();
            (r.is_error == Some(true), text(&r))
        }
    };
    let json_of = |s: &str| -> Value { serde_json::from_str(s).unwrap() };

    // The moment is facts only: the local time, the weekday, unix seconds.
    let overview = json_of(&call("library_overview", json!({})).await.1);
    assert!(overview["moment"]["now"].as_str().unwrap().contains('T'));
    assert!(
        overview["moment"]["weekday"]
            .as_str()
            .unwrap()
            .ends_with("day")
    );
    assert!(overview.get("spotlight").is_none());

    let found = json_of(
        &call(
            "search_library",
            json!({ "people": ["Michael Mann"], "sort": "year" }),
        )
        .await
        .1,
    );
    let (heat, thief) = (found[0]["id"].clone(), found[1]["id"].clone());

    let (failed, said) = call("set_spotlight", json!({ "id": heat, "headline": "Tonight", "note": "Mann's L.A. at night.", "for_hours": 5 })).await;
    assert!(!failed, "{said}");
    let overview = json_of(&call("library_overview", json!({})).await.1);
    assert_eq!(overview["spotlight"]["headline"], "Tonight");
    assert!(
        overview["spotlight"]["until"].as_i64().unwrap()
            > overview["moment"]["unix"].as_i64().unwrap()
    );
    let (failed, said) = call(
        "set_spotlight",
        json!({ "id": heat, "headline": "Gone", "for_hours": -1 }),
    )
    .await;
    assert!(failed && said.contains("passed"), "{said}");

    call(
        "show_works",
        json!({ "works": [{ "id": thief, "note": "The first Mann." }] }),
    )
    .await;
    let picks = json_of(&call("past_picks", json!({})).await.1);
    let vias: Vec<&str> = picks
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["via"].as_str().unwrap())
        .collect();
    assert_eq!(vias, ["chat", "spotlight"]);

    let people = json_of(&call("list_people", json!({ "role": "director" })).await.1);
    assert_eq!(
        people[0],
        json!({ "name": "Michael Mann", "works": 2, "watched": 0, "loved": 0 })
    );
    let threads = json_of(
        &call("common_threads", json!({ "ids": [heat, thief] }))
            .await
            .1,
    );
    assert_eq!(threads[0]["value"], "Michael Mann");
    let leads = json_of(&call("curation_leads", json!({})).await.1);
    assert_eq!(leads["directors_unseen"][0], json!(["Michael Mann", 0, 2]));

    let (_, cleared) = call("clear_spotlight", json!({})).await;
    assert_eq!(json_of(&cleared), json!({ "cleared": true }));
}
