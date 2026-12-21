#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { TASKS = 26, RESOURCES = 100, STEPS = 10000, TIME = 270000 };
enum { LOCK = 1, UNLOCK, WORK, STOP };
enum { PLAIN, PIP, PCP, MODES };
static const char *modes[] = {"Plain", "PIP", "PCP"};

typedef struct {
    char name[40];
    int priority, release, period, length, step[STEPS];
} Task;

typedef struct {
    pthread_mutex_t mutex;
    int owner, ceiling;
} Resource;

typedef struct {
    pthread_t thread;
    pthread_mutex_t gate;
    pthread_cond_t changed;
    Resource *resources;
    int command, resource, result;
} Worker;

typedef struct {
    int max_wait, hits, misses, chains;
    bool deadlock;
    char timeline[TIME + 1];
} Result;

static void fail(const char *message) {
    fprintf(stderr, "%s\n", message);
    exit(EXIT_FAILURE);
}

static void check(int status, const char *operation) {
    if (status) {
        fprintf(stderr, "%s: %s\n", operation, strerror(status));
        exit(EXIT_FAILURE);
    }
}

static void *worker_main(void *arg) {
    Worker *worker = arg;
    pthread_mutex_lock(&worker->gate);
    for (;;) {
        while (!worker->command) pthread_cond_wait(&worker->changed, &worker->gate);
        if (worker->command == STOP) {
            pthread_mutex_unlock(&worker->gate);
            return NULL;
        }
        worker->result = 0;
        pthread_mutex_t *resource = &worker->resources[worker->resource].mutex;
        if (worker->command == LOCK) worker->result = pthread_mutex_trylock(resource);
        if (worker->command == UNLOCK) worker->result = pthread_mutex_unlock(resource);
        if (worker->command == WORK) {
            volatile unsigned state = 1;
            for (int i = 0; i < 1000; ++i) state = 1664525u * state + 1013904223u;
        }
        worker->command = 0;
        pthread_cond_signal(&worker->changed);
    }
}

static void issue(Worker *worker, int command, int resource) {
    pthread_mutex_lock(&worker->gate);
    worker->resource = resource;
    worker->command = command;
    pthread_cond_signal(&worker->changed);
    while (worker->command) pthread_cond_wait(&worker->changed, &worker->gate);
    check(worker->result, "worker resource operation");
    pthread_mutex_unlock(&worker->gate);
}

typedef struct {
    FILE *file;
    int case_number;
    unsigned seed;
    long tick_delay_ns;
} Trace;

static void log_event(Trace log, Result *result, int mode, int now, const Task *tasks, const char *event,
                      int task, int resource, int blocker, int duration) {
    if (!strcmp(event, "run")) result->timeline[now] = 'A' + task;
    if (!strcmp(event, "idle")) memset(result->timeline + now, '.', (size_t)duration);
    if (!strcmp(event, "finish")) ++result->hits;
    if (!strcmp(event, "ready") && duration > result->max_wait) result->max_wait = duration;
    if (!strcmp(event, "chain")) ++result->chains;
    if (!strcmp(event, "deadline_miss") || !strcmp(event, "unfinished")) ++result->misses;
    if (!strcmp(event, "deadlock")) result->deadlock = true;
    if (!log.file) return;
    if (log.case_number) fprintf(log.file, "%u,%d,", log.seed, log.case_number);
    fprintf(log.file, "%s,%d,%s,%s,%d,%s,%d\n", modes[mode], now, event,
            task < 0 ? "" : tasks[task].name, resource, blocker < 0 ? "" : tasks[blocker].name, duration);
}

static int blocker_for(int task, int resource, int priority, int mode,
                       const Resource *resources) {
    if (resources[resource].owner >= 0) return resources[resource].owner;
    if (mode != PCP) return -1;
    int limit = 0, blocker = -1;
    for (int r = 1; r < RESOURCES; ++r) {
        if (resources[r].owner >= 0 && resources[r].owner != task && resources[r].ceiling > limit) {
            limit = resources[r].ceiling;
            blocker = resources[r].owner;
        }
    }
    return priority <= limit ? blocker : -1;
}

static void simulate(const Task *tasks, int count, int mode, bool fifo, Trace log, Result *result) {
    Resource resources[RESOURCES] = {0};
    Worker workers[TASKS];
    int pc[TASKS] = {0}, applied[TASKS] = {0}, previous_priority[TASKS] = {0};
    int block_since[TASKS], prior_blocker[TASKS], edge_since[TASKS], chain_since[TASKS];
    bool chained[TASKS] = {0}, released[TASKS] = {0}, requested[TASKS] = {0};
    memset(result, 0, sizeof *result);
    for (int r = 0; r < RESOURCES; ++r) {
        resources[r].owner = -1;
        check(pthread_mutex_init(&resources[r].mutex, NULL), "mutex initialization");
    }
    for (int i = 0; i < count; ++i) {
        block_since[i] = prior_blocker[i] = edge_since[i] = chain_since[i] = -1;
        for (int s = 0; s < tasks[i].length; ++s) {
            int r = tasks[i].step[s];
            if (mode == PCP && r > 0 && resources[r].ceiling < tasks[i].priority)
                resources[r].ceiling = tasks[i].priority;
        }
        workers[i] = (Worker){.resources = resources};
        check(pthread_mutex_init(&workers[i].gate, NULL), "worker gate");
        check(pthread_cond_init(&workers[i].changed, NULL), "worker condition");
        pthread_attr_t attributes;
        check(pthread_attr_init(&attributes), "pthread_attr_init");
        if (fifo) {
            struct sched_param params = {.sched_priority = tasks[i].priority};
            check(pthread_attr_setinheritsched(&attributes, PTHREAD_EXPLICIT_SCHED), "explicit scheduler");
            check(pthread_attr_setschedpolicy(&attributes, SCHED_FIFO), "SCHED_FIFO attributes");
            check(pthread_attr_setschedparam(&attributes, &params), "FIFO task priority");
            applied[i] = tasks[i].priority;
        }
        int created = pthread_create(&workers[i].thread, &attributes, worker_main, &workers[i]);
        pthread_attr_destroy(&attributes);
        check(created, fifo ? "pthread_create with SCHED_FIFO (requires Linux RT permissions)" : "pthread_create");
    }
    for (int r = 1; r < RESOURCES; ++r)
        if (resources[r].ceiling)
            log_event(log, result, mode, 0, tasks, "ceiling", -1, r, -1, resources[r].ceiling);

    int now = 0, finished = 0, last = -1;
    while (finished < count) {
        int wait[TASKS], effective[TASKS], next_release = -1;
        for (int i = 0; i < count; ++i) {
            const Task *task = &tasks[i];
            wait[i] = -1;
            effective[i] = task->priority;
            if (now < task->release) {
                if (next_release < 0 || task->release < next_release) next_release = task->release;
                continue;
            }
            if (pc[i] == task->length) continue;
            if (!released[i]) {
                released[i] = true;
                log_event(log, result, mode, now, tasks, "release", i, 0, -1, 0);
            }
            int op = task->step[pc[i]];
            if (op > 0 && requested[i]) wait[i] = blocker_for(i, op, task->priority, mode, resources);
            if (wait[i] != prior_blocker[i] && prior_blocker[i] >= 0) {
                int prior = prior_blocker[i];
                log_event(log, result, mode, now, tasks, "block_end", i, op, prior, now - edge_since[i]);
                if (task->priority > tasks[prior].priority)
                    log_event(log, result, mode, now, tasks, "inversion_end", i, op, prior, now - edge_since[i]);
            }
            if (wait[i] >= 0 && wait[i] != prior_blocker[i]) {
                edge_since[i] = now;
                if (block_since[i] < 0) block_since[i] = now;
                log_event(log, result, mode, now, tasks, "block", i, op, wait[i], 0);
                if (task->priority > tasks[wait[i]].priority)
                    log_event(log, result, mode, now, tasks, "inversion", i, op, wait[i], 0);
            }
            if (wait[i] < 0 && block_since[i] >= 0) {
                int duration = now - block_since[i];
                log_event(log, result, mode, now, tasks, "ready", i, op, prior_blocker[i], duration);
                block_since[i] = -1;

            }
        }
        for (int i = 0; i < count; ++i) {
            bool active_chain = wait[i] >= 0 && wait[wait[i]] >= 0;
            if (chained[i] && (!active_chain || wait[i] != prior_blocker[i])) {
                log_event(log, result, mode, now, tasks, "chain_end", i, tasks[i].step[pc[i]],
                          prior_blocker[i], now - chain_since[i]);
                chained[i] = false;
            }
            if (active_chain && !chained[i]) {
                chain_since[i] = now;
                chained[i] = true;
                log_event(log, result, mode, now, tasks, "chain", i, tasks[i].step[pc[i]], wait[i], 0);
            }
        }
        if (mode != PLAIN) {
            for (int pass = 0; pass < count; ++pass)
                for (int i = 0; i < count; ++i)
                    if (wait[i] >= 0 && effective[wait[i]] < effective[i])
                        effective[wait[i]] = effective[i];
        }
        int chosen = -1;
        for (int i = 0; i < count; ++i) {
            prior_blocker[i] = wait[i];
            if (!released[i] || pc[i] == tasks[i].length) continue;
            if (effective[i] != previous_priority[i]) {
                if (previous_priority[i] || effective[i] != tasks[i].priority)
                    log_event(log, result, mode, now, tasks, "priority", i, 0, -1, effective[i]);
                previous_priority[i] = effective[i];
            }
            if (fifo && applied[i] != effective[i]) {
                struct sched_param params = {.sched_priority = effective[i]};
                check(pthread_setschedparam(workers[i].thread, SCHED_FIFO, &params), "SCHED_FIFO");
                applied[i] = effective[i];
            }
            if (wait[i] < 0 && (chosen < 0 || effective[i] > effective[chosen] ||
                (effective[i] == effective[chosen] && i == last))) chosen = i;
        }
        if (chosen < 0) {
            if (next_release >= 0) {
                log_event(log, result, mode, now, tasks, "idle", -1, 0, -1, next_release - now);
                now = next_release;
                last = -1;
                continue;
            }
            log_event(log, result, mode, now, tasks, "deadlock", -1, 0, -1, 0);
            for (int i = 0; i < count; ++i) {
                if (pc[i] == tasks[i].length) continue;
                int r = tasks[i].step[pc[i]];
                log_event(log, result, mode, now, tasks, "unfinished", i, r, wait[i], now - tasks[i].release);
                if (block_since[i] >= 0)
                    log_event(log, result, mode, now, tasks, "wait_censored", i, r, wait[i], now - block_since[i]);
                if (wait[i] >= 0 && tasks[i].priority > tasks[wait[i]].priority)
                    log_event(log, result, mode, now, tasks, "inversion_censored", i, r, wait[i], now - edge_since[i]);
                if (chained[i])
                    log_event(log, result, mode, now, tasks, "chain_censored", i, r, wait[i], now - chain_since[i]);
            }
            break;
        }
        int op = tasks[chosen].step[pc[chosen]];
        if (op > 0 && !requested[chosen])
            log_event(log, result, mode, now, tasks, "lock_request", chosen, op, -1, 0);
        if (op > 0 && blocker_for(chosen, op, tasks[chosen].priority, mode, resources) >= 0) {
            requested[chosen] = true;
            continue;
        }
        requested[chosen] = false;
        ++pc[chosen];
        if (!op) {
            if (last != chosen) {
                if (last >= 0 && pc[last] < tasks[last].length && wait[last] < 0)
                    log_event(log, result, mode, now, tasks, "preempt", last, 0, -1, 0);
                log_event(log, result, mode, now, tasks, "dispatch", chosen, 0, -1, 0);
            }
            issue(&workers[chosen], WORK, 0);
            log_event(log, result, mode, now, tasks, "run", chosen, 0, -1, 1);
            if (log.tick_delay_ns) {
                struct timespec remaining = {.tv_nsec = log.tick_delay_ns};
                while (nanosleep(&remaining, &remaining) < 0 && errno == EINTR) {}
            }
            ++now;
            last = chosen;
        } else {
            int resource = abs(op);
            issue(&workers[chosen], op > 0 ? LOCK : UNLOCK, resource);
            resources[resource].owner = op > 0 ? chosen : -1;
            log_event(log, result, mode, now, tasks, op > 0 ? "lock" : "unlock", chosen, resource, -1, 0);
        }
        if (pc[chosen] == tasks[chosen].length) {
            ++finished;
            bool missed = now - tasks[chosen].release > tasks[chosen].period;
            log_event(log, result, mode, now, tasks, missed ? "deadline_miss" : "finish",
                      chosen, 0, -1, now - tasks[chosen].release);
        }
    }
    for (int r = 1; r < RESOURCES; ++r)
        if (resources[r].owner >= 0) issue(&workers[resources[r].owner], UNLOCK, r);
    for (int i = 0; i < count; ++i) {
        pthread_mutex_lock(&workers[i].gate);
        workers[i].command = STOP;
        pthread_cond_signal(&workers[i].changed);
        pthread_mutex_unlock(&workers[i].gate);
        pthread_join(workers[i].thread, NULL);
        pthread_cond_destroy(&workers[i].changed);
        pthread_mutex_destroy(&workers[i].gate);
    }
    for (int r = 0; r < RESOURCES; ++r) pthread_mutex_destroy(&resources[r].mutex);
}

static long number(const char *token, long low, long high) {
    char *end;
    errno = 0;
    long value = token ? strtol(token, &end, 10) : 0;
    if (!token || errno || end == token || *end || value < low || value > high)
        fail("Missing or out-of-range scenario value or command argument");
    return value;
}

static int load(const char *path, Task *tasks) {
    FILE *file = fopen(path, "r");
    if (!file) fail("Cannot open scenario");
    char *line = NULL;
    size_t capacity = 0;
    int count = 0;
    bool csv = false, format_known = false;
    const char *space = " \t\r\n";
    while (getline(&line, &capacity, file) >= 0) {
        char *start = line + strspn(line, space);
        if (!*start || *start == '#') continue;
        if (!format_known) {
            format_known = true;
            if (!strncmp(start, "name,priority,release,period,steps", 34) &&
                (start[34] == '\0' || start[34] == '\r' || start[34] == '\n')) {
                csv = true;
                continue;
            }
        }
        if (csv) {
            for (int column = 0; column < 4; ++column) {
                char *comma = strchr(start, ',');
                if (!comma || comma == start || strcspn(start, space) < (size_t)(comma - start))
                    fail("Expected four nonempty CSV fields followed by space-separated steps");
                *comma = ' ';
                start = comma + 1;
            }
            if (strchr(start, ',')) fail("Expected five CSV columns");
        }
        char *cursor;
        char *token = strtok_r(line, space, &cursor);
        if (!token || *token == '#') continue;
        if (count == TASKS || strlen(token) >= sizeof tasks[0].name ||
            strspn(token, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-") != strlen(token))
            fail("Invalid task name or too many tasks");
        for (int i = 0; i < count; ++i)
            if (!strcmp(tasks[i].name, token)) fail("Duplicate task name");
        Task *task = &tasks[count++];
        strcpy(task->name, token);
        task->priority = number(strtok_r(NULL, space, &cursor), 1, 99);
        task->release = number(strtok_r(NULL, space, &cursor), 0, 10000);
        task->period = number(strtok_r(NULL, space, &cursor), 1, 10000);
        int stack[RESOURCES], depth = 0, cpu = 0;
        bool held[RESOURCES] = {0};
        while ((token = strtok_r(NULL, space, &cursor))) {
            bool lock = *token == '+' || *token == '-';
            int op = number(token, lock ? -99 : 1, lock ? 99 : 1000);
            if (!op) fail("Resource zero is reserved");
            int length = lock ? 1 : op;
            if (task->length + length > STEPS) fail("Task exceeds step limit");
            if (lock) {
                if (op > 0) {
                    if (held[op]) fail("Duplicate acquisition");
                    held[op] = true;
                    stack[depth++] = op;
                } else {
                    if (!depth || stack[depth - 1] != -op) fail("Unlock must match innermost lock");
                    --depth;
                    held[-op] = false;
                }
                task->step[task->length++] = op;
            } else {
                cpu += length;
                while (length--) task->step[task->length++] = 0;
            }
        }
        if (depth || !cpu) fail("Expected CPU steps and balanced locks");
    }
    free(line);
    fclose(file);
    if (!count) fail("Empty scenario");
    return count;
}

static void random_case(Task *tasks, int count) {
    int priorities[TASKS];
    for (int i = 0; i < count; ++i) priorities[i] = 5 + 3*i + rand()%3;
    for (int i = count - 1; i > 0; --i) {
        int j = rand()%(i + 1), saved = priorities[i];
        priorities[i] = priorities[j];
        priorities[j] = saved;
    }
    for (int i = 0; i < count; ++i) {
        Task *task = &tasks[i];
        snprintf(task->name, sizeof task->name, "Task%d", i + 1);
        task->priority = priorities[i];
        task->release = i ? 1 + rand()%8 : 0;
        task->period = 5 + rand()%18;
        int resource = 1 + rand()%2, budget = 2 + rand()%6;
        bool shared = i % 3 != 1;
        bool nested = shared && rand()%3 == 0;
        task->length = 0;
        if (shared) task->step[task->length++] = resource;
        if (nested) {
            task->step[task->length++] = 0;
            task->step[task->length++] = 3 - resource;
        }
        for (int s = 0; s < budget; ++s) task->step[task->length++] = 0;
        if (nested) task->step[task->length++] = -(3 - resource);
        if (shared) task->step[task->length++] = -resource;
    }
}

static FILE *output(const char *name) {
    FILE *file = fopen(name, "w");
    if (!file) fail("Cannot open output CSV");
    return file;
}

int main(int argc, char **argv) {
    static Task tasks[TASKS];
    static Result results[MODES];
    if (argc < 2 || argc > 5)
        fail("Usage: ./invertx scenario-file [--fifo|--observe] | ./invertx --stress [count] [seed] [--fifo]");
    if (!strcmp(argv[1], "--case")) {
        if (argc != 4) fail("Usage: ./invertx --case SEED CASE_NUMBER");
        unsigned seed = number(argv[2], 0, 2147483647);
        int index = number(argv[3], 1, 10000);
        srand(seed);
        int size = 0;
        for (int i = 0; i < index; ++i) {
            size = 3 + i % 8;
            random_case(tasks, size);
        }
        printf("# InvertX seed %u case %d\n", seed, index);
        for (int i = 0; i < size; ++i) {
            const Task *task = &tasks[i];
            printf("%s %d %d %d", task->name, task->priority, task->release, task->period);
            for (int j = 0; j < task->length; ++j) {
                int op = task->step[j];
                if (op) printf(" %+d", op);
                else printf(" 1");
            }
            putchar('\n');
        }
        return 0;
    }
    if (!strcmp(argv[1], "--stress")) {
        bool fifo = argc == 5 && !strcmp(argv[4], "--fifo");
        if (argc == 5 && !fifo) fail("Unknown stress option");
        int count = argc > 2 ? number(argv[2], 1, 10000) : 100;
        unsigned seed = argc > 3 ? number(argv[3], 0, 2147483647) : 42;
        srand(seed);
        FILE *csv = output("stress.csv");
        FILE *events = output("stress-events.csv");
        fputs("seed,case,mode,tick,event,task,resource,blocker,duration\n", events);
        fputs("seed,case,tasks,mode,max_block,misses,chain_events,deadlock\n", csv);
        int missed[MODES] = {0}, worst[MODES] = {0}, deadlocks[MODES] = {0}, chained[MODES] = {0};
        for (int i = 0; i < count; ++i) {
            int size = 3 + i % 8;
            random_case(tasks, size);
            for (int mode = 0; mode < MODES; ++mode) {
                Result *r = &results[mode];
                simulate(tasks, size, mode, fifo, (Trace){.file = events, .case_number = i + 1, .seed = seed}, r);
                missed[mode] += r->misses > 0;
                if (r->max_wait > worst[mode]) worst[mode] = r->max_wait;
                deadlocks[mode] += r->deadlock;
                chained[mode] += r->chains > 0;
                fprintf(csv, "%u,%d,%d,%s,%d,%d,%d,%d\n", seed,i+1,size,modes[mode],
                        r->max_wait,r->misses,r->chains,r->deadlock);
            }
        }
        if (fclose(csv)) fail("Writing stress.csv failed");
        if (fclose(events)) fail("Writing stress-events.csv failed");
        for (int m = 0; m < MODES; ++m)
            printf("%-5s %5.1f%% scenarios with misses | max resolved wait %d | %5.1f%% with chains | deadlocks %d\n",
                   modes[m],100.0*missed[m]/count,worst[m],100.0*chained[m]/count,deadlocks[m]);
        return 0;
    }
    bool fifo = argc == 3 && !strcmp(argv[2], "--fifo");
    bool observe = argc == 3 && !strcmp(argv[2], "--observe");
    if (argc > 2 && !fifo && !observe) fail("Unknown scenario option");
    int count = load(argv[1], tasks);
    FILE *csv = output("events.csv");
    long tick_delay = 0;
    if (observe) {
        int cpu_ticks = 0;
        for (int i = 0; i < count; ++i)
            for (int step = 0; step < tasks[i].length; ++step)
                cpu_ticks += tasks[i].step[step] == 0;
        tick_delay = 3500000000L / cpu_ticks;
        if (tick_delay > 145000000L) tick_delay = 145000000L;
        if (tick_delay < 100000L) tick_delay = 0;
        if (setvbuf(csv, NULL, _IOLBF, 0)) fail("Unable to stream event trace");
    }
    fputs("mode,tick,event,task,resource,blocker,duration\n", csv);
    for (int i = 0; i < count; ++i) printf("%c=%s  ", 'A'+i,tasks[i].name);
    putchar('\n');
    for (int m = 0; m < MODES; ++m) {
        Result *r = &results[m];
        simulate(tasks,count,m,fifo,(Trace){.file = csv, .tick_delay_ns = tick_delay},r);
        printf("%-5s max resolved wait %d | misses %d | on time %d | chain events %d%s\n",
               modes[m],r->max_wait,r->misses,r->hits,r->chains,r->deadlock ? " | deadlock" : "");
    }
    enum { WIDTH = 18 };
    size_t length[MODES], horizon = 0;
    for (int m = 0; m < MODES; ++m) {
        length[m] = strlen(results[m].timeline);
        if (length[m] > horizon) horizon = length[m];
    }
    printf("\nExecution timeline (. = idle, blank = run ended)\n");
    printf("%-13s | %-*s | %-*s | %-*s\n", "Ticks", WIDTH, "Plain", WIDTH, "PIP", WIDTH, "PCP");
    for (size_t tick = 0; tick < horizon; tick += WIDTH) {
        size_t end = tick + WIDTH < horizon ? tick + WIDTH : horizon;
        printf("%6zu-%-6zu", tick, end - 1);
        for (int m = 0; m < MODES; ++m) {
            const char *segment = tick < length[m] ? results[m].timeline + tick : "";
            printf(" | %-*.*s", WIDTH, WIDTH, segment);
        }
        putchar('\n');
    }
    if (fclose(csv)) fail("Writing events.csv failed");
    return 0;
}
