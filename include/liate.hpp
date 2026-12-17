#pragma once

/**
 * Liate (`liate.cpp` v0.6.0) — Runtime for Object-Oriented Agents.
 * Umbrella C++23 header bringing in all 5 L·I·A·T·E layers:
 *   L[llm] · I[integration] · A[agent] · T[tools] · E[environment]
 */
#include "liate/agent.hpp"
#include "liate/c_api.h"
#include "liate/env.hpp"
#include "liate/integration.hpp"
#include "liate/json.hpp"
#include "liate/llm.hpp"
#include "liate/orchestrator.hpp"
#include "liate/runtime.hpp"
#include "liate/tools.hpp"
