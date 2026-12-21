CC = gcc
CFLAGS = -std=c11 -O2 -Wall -Wextra -Wpedantic
.RECIPEPREFIX = >
.PHONY: demo stress
invertx: scheduler.c
>$(CC) $(CFLAGS) -pthread scheduler.c -o invertx
demo: invertx
>./invertx scenarios/classic.txt
stress: invertx
>./invertx --stress 100 42
.PHONY: dashboard
dashboard: invertx
>python3 export.py
.PHONY: test tsan
test: invertx
>python3 test_scheduler.py
tsan: scheduler.c
>$(CC) -std=c11 -O1 -g -Wall -Wextra -Wpedantic -pthread -fsanitize=thread scheduler.c -o invertx-tsan
>python3 test_scheduler.py --tsan $(TSAN_RUNNER)
.PHONY: serve
serve: invertx
>python3 serve.py
.PHONY: lab
SCENARIO ?= scenarios/classic.txt
COUNT ?= 100
SEED ?= 42
SCHED_FLAGS ?=
lab: invertx
>./invertx "$(SCENARIO)" $(SCHED_FLAGS)
>./invertx --stress $(COUNT) $(SEED) $(SCHED_FLAGS)
>python3 export.py --events events.csv --stress-events stress-events.csv
