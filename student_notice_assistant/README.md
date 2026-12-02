# Student Notice Assistant and HubQuery

HubQuery is the Student Hub extension's local intent parser. A constrained Qwen model translates flexible questions into a strict query schema; Python validates it, filters actual Student Hub records, and formats the answer. Common queries use deterministic rules before loading the model. The model does not generate factual answers.

Subject filters recognize common aliases such as Math/Maths, Bio, Chem, Phys, CS/CompSci, SST, PolSci, and the other listed academic abbreviations. They resolve against subjects actually present in Student Hub data; if an alias matches multiple saved subjects, HubQuery asks which one.

## Run with Student Hub

Create a Python environment, install dependencies, and start the API from the repository root:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r student_notice_assistant/requirements.txt
npm run assistant:api
```

The API listens only on `127.0.0.1:8765`. Keep it running while using AI Assistant in the extension. A “Failed to fetch” message means the browser cannot reach this local service; start it and use **Check connection** in the assistant panel. Common questions can be answered without loading the model. Flexible questions download the quantized Qwen model (about 491 MB) the first time.

## Setup

For standalone CLI use, start `python -m student_notice_assistant.main`. The first ingestion downloads `sentence-transformers/all-MiniLM-L6-v2` to create local embeddings. The first question with a relevant match downloads the official `Qwen/Qwen2.5-0.5B-Instruct-GGUF` Q4_K_M model (about 491 MB) and runs it locally through `llama.cpp`. Its quantized weights and 4,096-token context use much less disk and RAM than the previous 3B FP32 model. The standalone CLI index is `~/.student_hub_notice_assistant/notice_index.npz`. Unchanged records reuse their saved embeddings.

Model files may be downloaded from Hugging Face, but student messages, embeddings, and questions are never sent to an inference API. A cloud-inference fallback is intentionally not provided because it would transmit private school records to a third party. Install the updated requirements after activating the project virtual environment; `llama-cpp-python` may need a C/C++ build toolchain on macOS.

## Use

Choose to load a `.txt` or `.json` export, paste messages (finish with `END` on its own line), or query an existing local index. Ask multiple questions, then enter `/exit`.

The text parser supports plain text and common bracketed or dash-separated chat exports. JSON can be a list of message objects or an object containing a `messages`, `notices`, `announcements`, `items`, `records`, or `data` collection. Sender and timestamp fields are retained when present. Blank lines and pure-emoji chatter are removed. Long records are chunked at 1,200 characters.

Specific questions use cosine similarity with a default minimum score of `0.35` and return up to five records. Broad requests to summarize all messages or notices bypass similarity filtering and pass the full local index to the condenser. Change `threshold` or `top_k` when constructing `NoticeRetriever` in `main.py` if needed.
