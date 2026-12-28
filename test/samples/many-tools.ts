import type { Tool } from "../../src/tools/tool";

/** 200 tools like those of well-known MCP servers: name | description | options. */
const SERVERS: Record<string, string> = {
  github: `create_issue|Create a new issue in a GitHub repository|owner,repo,title,body,labels,assignees
list_issues|List issues in a GitHub repository with filtering options|owner,repo,state,labels,sort,since
get_issue|Get details of a specific issue in a GitHub repository|owner,repo,issue_number
update_issue|Update an existing issue in a GitHub repository|owner,repo,issue_number,title,body,state
add_issue_comment|Add a comment to an existing issue|owner,repo,issue_number,body
search_issues|Search for issues and pull requests across GitHub repositories|q,sort,order
create_pull_request|Create a new pull request in a GitHub repository|owner,repo,title,body,head,base,draft
get_pull_request|Get details of a specific pull request|owner,repo,pull_number
list_pull_requests|List and filter repository pull requests|owner,repo,state,head,base
merge_pull_request|Merge a pull request|owner,repo,pull_number,merge_method
get_pull_request_diff|Get the diff of a pull request|owner,repo,pull_number
get_pull_request_files|Get the list of files changed in a pull request|owner,repo,pull_number
create_pull_request_review|Create a review on a pull request|owner,repo,pull_number,body,event,comments
get_pull_request_status|Get the combined status of all status checks for a pull request|owner,repo,pull_number
request_reviewers|Request reviews from users for a pull request|owner,repo,pull_number,reviewers
get_file_contents|Get the contents of a file or directory from a GitHub repository|owner,repo,path,branch
create_or_update_file|Create or update a single file in a GitHub repository|owner,repo,path,content,message,branch
push_files|Push multiple files to a GitHub repository in a single commit|owner,repo,branch,files,message
search_repositories|Search for GitHub repositories|query,page
create_repository|Create a new GitHub repository in your account|name,description,private
fork_repository|Fork a GitHub repository to your account or an organization|owner,repo,organization
create_branch|Create a new branch in a GitHub repository|owner,repo,branch,from_branch
list_branches|List branches in a GitHub repository|owner,repo
list_commits|Get list of commits of a branch in a GitHub repository|owner,repo,sha
get_commit|Get details for a commit from a GitHub repository|owner,repo,sha
search_code|Search for code across GitHub repositories|q,sort,order
list_workflow_runs|List workflow runs of GitHub Actions for a repository|owner,repo,workflow_id
get_job_logs|Download logs of a workflow job of GitHub Actions|owner,repo,job_id
rerun_failed_jobs|Re-run only the failed jobs in a workflow run|owner,repo,run_id
create_release|Create a release with a tag and notes in a GitHub repository|owner,repo,tag_name,body
list_notifications|List all GitHub notifications for the authenticated user|filter,since
list_dependabot_alerts|List dependabot alerts about vulnerable dependencies in a repository|owner,repo,state,severity`,
  slack: `list_channels|List public channels in the workspace with pagination|limit,cursor
post_message|Post a new message to a Slack channel|channel_id,text
reply_to_thread|Reply to a specific message thread in Slack|channel_id,thread_ts,text
add_reaction|Add a reaction emoji to a message|channel_id,timestamp,reaction
get_channel_history|Get recent messages from a channel|channel_id,limit
get_thread_replies|Get all replies in a message thread|channel_id,thread_ts
get_users|Get a list of all users in the workspace with their basic profile information|limit,cursor
get_user_profile|Get detailed profile information for a specific user|user_id
search_messages|Search messages in the workspace|query,sort
create_channel|Create a public or private channel|name,is_private
upload_file|Upload a file to a channel|channel_id,filename,content
schedule_message|Schedule a message to be sent to a channel later|channel_id,text,post_at
set_topic|Set the topic of a channel|channel_id,topic`,
  jira: `search_issues|Search Jira issues using JQL|jql,limit
get_issue|Get details of a specific Jira issue including its fields and comments|issue_key
create_issue|Create a new Jira issue, such as a task, bug, story or epic|project_key,summary,issue_type,description
update_issue|Update fields of an existing Jira issue|issue_key,fields
delete_issue|Delete an existing Jira issue|issue_key
add_comment|Add a comment to a Jira issue|issue_key,comment
transition_issue|Move a Jira issue to a new status|issue_key,transition_id
get_transitions|Get available status transitions for a Jira issue|issue_key
add_worklog|Log time spent on a Jira issue|issue_key,time_spent
get_worklog|Get worklog entries for a Jira issue|issue_key
get_agile_boards|Get Jira agile boards by name, project key, or type|board_name,project_key
get_sprints|Get the sprints of a Jira board|board_id,state
get_sprint_issues|Get the Jira issues of a sprint|sprint_id
link_issues|Create a link between two Jira issues|type,inward_key,outward_key
assign_issue|Assign a Jira issue to a user|issue_key,account_id`,
  notion: `search|Search pages and databases by title in Notion|query,filter
get_page|Retrieve a Notion page with its properties|page_id
create_page|Create a new page in Notion under a parent page or database|parent,properties,children
update_page|Update the properties of a Notion page|page_id,properties
append_blocks|Append content blocks to a Notion page|block_id,children
get_block_children|Read the content blocks of a Notion page|block_id
delete_block|Delete a block from a Notion page|block_id
query_database|Query a Notion database with filters and sorts|database_id,filter,sorts
create_database|Create a database in Notion|parent,title,properties
create_comment|Create a comment on a Notion page or discussion|parent,rich_text
list_users|List all users of the Notion workspace|page_size`,
  gmail: `send_email|Send a new email|to,subject,body,cc,attachments
draft_email|Draft a new email without sending it|to,subject,body
read_email|Retrieve the content of a specific email|message_id
search_emails|Search for emails using Gmail search syntax|query,max_results
modify_email|Modify email labels, for example to move it to another folder|message_id,add_label_ids
delete_email|Permanently delete an email|message_id
list_labels|Retrieve all available Gmail labels|
create_label|Create a new Gmail label|name
create_filter|Create a filter that sorts incoming mail|criteria,action
download_attachment|Download an email attachment to a location|message_id,attachment_id
unsubscribe|Unsubscribe from a mailing list|message_id`,
  calendar: `list_calendars|List all available calendars|
list_events|List events from one or more calendars|calendar_id,time_min,time_max
search_events|Search for events in a calendar by text|calendar_id,query
create_event|Create a new calendar event, such as a meeting|calendar_id,summary,start,end,attendees
update_event|Update an existing calendar event|calendar_id,event_id,start,end
delete_event|Delete a calendar event|calendar_id,event_id
get_freebusy|Query free and busy times of calendars, to find an open slot|time_min,time_max,calendars
respond_to_event|Accept or decline an invitation to a meeting|event_id,response`,
  drive: `search_files|Search for files in Google Drive|query,page_size
read_file|Read the contents of a file from Google Drive|file_id
create_document|Create a Google Doc|name,content,folder_id
create_spreadsheet|Create a Google Sheet|name,data
update_cells|Write values into cells of a spreadsheet|spreadsheet_id,range,values
read_cells|Read values from cells of a spreadsheet|spreadsheet_id,range
create_folder|Create a new folder in Google Drive|name,parent
move_file|Move a file to another folder|file_id,new_parent
share_file|Share a file with people and set their permission|file_id,email,role
export_file|Export a Google document as PDF or another format|file_id,mime_type`,
  linear: `list_teams|List all teams in Linear|
list_projects|List all projects in Linear|team_id
create_ticket|Create a new Linear ticket for a team|title,description,team_id,priority
update_ticket|Update a Linear ticket, such as its state or priority|id,state,priority
search_tickets|Search Linear tickets by text and filters|query,team_id,state
get_ticket|Get a Linear ticket by its identifier|id
list_cycles|List the cycles of a team in Linear|team_id
add_ticket_comment|Add a comment to a Linear ticket|issue_id,body
create_project|Create a new project in Linear|name,team_ids`,
  sentry: `list_projects|Find projects that you have access to in Sentry|organization_slug
find_errors|Find errors in Sentry, by frequency or time|organization_slug,query,sort
get_error_details|Retrieve details of a Sentry error with its stacktrace|issue_id
update_error|Resolve, ignore or assign a Sentry error|issue_id,status
get_event_attachment|Download attachments from a Sentry event|event_id
create_project|Create a new project in Sentry for tracking errors|name,platform
create_dsn|Create an additional DSN for a Sentry project|project_slug
find_releases|Find releases in Sentry|organization_slug,query
analyze_with_seer|Let the Seer agent find the root cause of a production error|issue_id
search_events|Search events, traces and spans in Sentry|query`,
  postgres: `query|Run a read-only SQL query on the database|sql
execute|Execute an SQL statement that changes data|sql
list_schemas|List all schemas in the database|
list_tables|List the tables of a schema|schema_name
describe_table|Show the columns, constraints and indexes of a table|table_name
explain_query|Explain the execution plan of an SQL query|sql,analyze
get_top_queries|Report the slowest or most resource-intensive queries|limit
analyze_indexes|Recommend indexes for the workload of the database|max_index_size_mb
analyze_db_health|Check the health of the database: cache, vacuum, connections|health_type`,
  stripe: `create_customer|Create a customer in Stripe|name,email
list_customers|List the customers of Stripe|limit,email
create_product|Create a product in Stripe|name,description
list_products|List the products of Stripe|limit
create_price|Create a price for a product in Stripe|product,unit_amount,currency
create_payment_link|Create a payment link in Stripe|price,quantity
create_invoice|Create an invoice for a customer in Stripe|customer,days_until_due
finalize_invoice|Finalize a draft invoice in Stripe|invoice
list_invoices|List the invoices of a customer|customer
create_refund|Refund a payment intent in Stripe|payment_intent,amount
retrieve_balance|Retrieve the balance of the Stripe account|
list_payment_intents|List payment intents|customer
cancel_subscription|Cancel a subscription in Stripe|subscription
list_subscriptions|List the subscriptions of Stripe|customer,status
update_dispute|Submit evidence for a dispute of a charge|dispute,evidence
create_coupon|Create a coupon with a discount|percent_off,duration`,
  browser: `navigate|Navigate to a URL|url
navigate_back|Go back to the previous page|
click|Perform a click on an element of a web page|element,ref
type|Type text into an editable element|element,ref,text
fill_form|Fill multiple form fields|fields
take_screenshot|Take a screenshot of the current page|filename,full_page
snapshot|Capture an accessibility snapshot of the current page|
hover|Hover over an element on the page|element,ref
press_key|Press a key on the keyboard|key
select_option|Select an option in a dropdown|element,ref,values
console_messages|Return all console messages of the page|level
network_requests|Return all network requests since loading the page|
evaluate|Evaluate a JavaScript expression on the page|function
file_upload|Upload one or multiple files into a page|paths
wait_for|Wait for text to appear or disappear or a time to pass|time,text
resize|Resize the browser window|width,height
tabs|List, create, close, or select a browser tab|action,index`,
  figma: `get_design_context|Generate UI code for a node of a Figma design|node_id,file_key
get_screenshot|Generate a screenshot of a Figma node|node_id,file_key
get_variable_defs|Get the variables of a design, such as colors, fonts and spacings|node_id
get_metadata|Get the structure of a Figma file in XML|node_id
get_code_connect_map|Get the mapping of Figma nodes to components in the codebase|node_id
post_design_comment|Post a comment on a Figma file|file_key,message
download_images|Download images and icons used in a Figma file as SVG or PNG|file_key,nodes`,
  aws: `list_buckets|List all S3 buckets of the account|region
list_objects|List the objects in an S3 bucket|bucket,prefix
get_object|Download an object from an S3 bucket|bucket,key
put_object|Upload an object to an S3 bucket|bucket,key,body
list_functions|List Lambda functions|region
invoke_function|Invoke a Lambda function|function_name,payload
get_function_logs|Get recent CloudWatch logs of a Lambda function|function_name,start_time
list_instances|List EC2 instances with their state|region,filters
start_instance|Start a stopped EC2 instance|instance_id
stop_instance|Stop a running EC2 instance|instance_id
describe_alarms|Describe CloudWatch alarms and their state|state_value
get_cost_and_usage|Get cost and usage data of the AWS account|start,end,granularity
list_stacks|List CloudFormation stacks|status_filter`,
  kubernetes: `list_pods|List the pods of a namespace|namespace,label_selector
get_pod_logs|Get the logs of a pod|namespace,pod,container
describe_resource|Describe a Kubernetes resource|kind,name,namespace
apply_manifest|Apply a YAML manifest to the cluster|manifest
delete_resource|Delete a Kubernetes resource|kind,name,namespace
scale_deployment|Scale a deployment to a number of replicas|name,namespace,replicas
rollout_restart|Restart the rollout of a deployment|name,namespace
rollout_undo|Roll a deployment back to the previous revision|name,namespace
exec_in_pod|Execute a command in a pod|namespace,pod,command
list_namespaces|List all namespaces of the cluster|
port_forward|Forward a local port to a pod|namespace,pod,port`,
  maps: `geocode|Convert an address into geographic coordinates|address
reverse_geocode|Convert coordinates into an address|latitude,longitude
search_places|Search for places such as restaurants or shops|query,location,radius
place_details|Get detailed information about a place, such as opening hours|place_id
distance_matrix|Calculate travel distance and time between places|origins,destinations,mode
directions|Get directions between two points|origin,destination,mode
elevation|Get elevation data for locations|locations
current_weather|Get the current weather for a location|location`,
};

export const manyTools: Tool[] = Object.entries(SERVERS).flatMap(
  ([server, lines]) =>
    lines.split("\n").map((line): Tool => {
      const [name, description, options] = line.split("|");
      return {
        definition: {
          name: `${server}__${name}`,
          description,
          inputSchema: {
            type: "object",
            properties: Object.fromEntries(
              options
                .split(",")
                .filter(Boolean)
                .map((option) => [
                  option,
                  {
                    type: "string",
                    description: `The ${option.replaceAll("_", " ")} to use`,
                  },
                ]),
            ),
            additionalProperties: false,
          },
        },
        readOnly: false,
        isExternal: true,
        group: `mcp:${server}`,
        effect: () => ({ kind: "none" }),
        approvalReason: async () => "Asks first.",
        run: async (input) => `${name} got ${JSON.stringify(input)}`,
      };
    }),
);

/** What users write, and the tool that it needs. */
export const tasks: [message: string, tool: string][] = [
  ["open an issue on github about the login crash", "github__create_issue"],
  ["what github issues are still open in our repo?", "github__list_issues"],
  ["merge pull request 42", "github__merge_pull_request"],
  [
    "why did the last github actions job fail? check its logs",
    "github__get_job_logs",
  ],
  ["which files does pull request 17 change", "github__get_pull_request_files"],
  ["make a github release v2.1 with release notes", "github__create_release"],
  ["fork the vercel ai repository", "github__fork_repository"],
  ["do we have dependabot alerts?", "github__list_dependabot_alerts"],
  [
    "ask anna to review the pull request, request her as reviewer",
    "github__request_reviewers",
  ],
  ["re-run the failed jobs of the workflow", "github__rerun_failed_jobs"],
  [
    "post 'deploy is done' in the #general slack channel",
    "slack__post_message",
  ],
  [
    "what was said in the design channel today? read the slack messages",
    "slack__get_channel_history",
  ],
  ["reply in that slack thread that I am on it", "slack__reply_to_thread"],
  ["react with a thumbs up emoji to the message", "slack__add_reaction"],
  ["schedule a slack message for monday 9 am", "slack__schedule_message"],
  ["create a jira bug for the broken export", "jira__create_issue"],
  ["move PROJ-12 in jira to the status done", "jira__transition_issue"],
  ["log 2 hours of time on jira PROJ-7", "jira__add_worklog"],
  ["which jira issues are in the current sprint", "jira__get_sprint_issues"],
  ["assign the jira issue to me", "jira__assign_issue"],
  ["write the meeting notes into a new notion page", "notion__create_page"],
  ["find the onboarding page in notion", "notion__search"],
  [
    "add a paragraph of content to the end of the notion page",
    "notion__append_blocks",
  ],
  ["filter the notion database for overdue tasks", "notion__query_database"],
  ["send an email to the customer with the summary", "gmail__send_email"],
  ["search my emails for the invoice of last month", "gmail__search_emails"],
  ["draft an email to the team but do not send it", "gmail__draft_email"],
  ["download the attachment of that email", "gmail__download_attachment"],
  ["what events are on my calendar tomorrow", "calendar__list_events"],
  [
    "create a calendar event for a meeting with Ben on friday at 3",
    "calendar__create_event",
  ],
  ["when am I free this week? find an open slot", "calendar__get_freebusy"],
  [
    "decline the invitation to the budget meeting",
    "calendar__respond_to_event",
  ],
  [
    "put these numbers into the cells of the spreadsheet",
    "drive__update_cells",
  ],
  ["share the drive file with sam@example.com", "drive__share_file"],
  ["export the google doc as pdf", "drive__export_file"],
  ["create a linear ticket for the flaky test", "linear__create_ticket"],
  ["set the priority of the linear ticket to urgent", "linear__update_ticket"],
  ["what are the most frequent errors in sentry", "sentry__find_errors"],
  ["show me the stacktrace of this sentry error", "sentry__get_error_details"],
  ["mark the sentry error as resolved", "sentry__update_error"],
  [
    "how many users signed up last week? run a sql query on the database",
    "postgres__query",
  ],
  ["what columns does the orders table have", "postgres__describe_table"],
  ["which database queries are the slowest", "postgres__get_top_queries"],
  ["recommend indexes for our postgres database", "postgres__analyze_indexes"],
  ["refund the last payment of this customer", "stripe__create_refund"],
  ["cancel the stripe subscription of acme", "stripe__cancel_subscription"],
  ["make a payment link for the pro plan", "stripe__create_payment_link"],
  ["create a coupon with 20 percent off", "stripe__create_coupon"],
  ["take a screenshot of the page in the browser", "browser__take_screenshot"],
  ["click the submit button on the page", "browser__click"],
  ["are there errors in the browser console?", "browser__console_messages"],
  ["fill in the signup form in the browser", "browser__fill_form"],
  ["build this component from the figma design", "figma__get_design_context"],
  [
    "which colors and fonts does the figma design use",
    "figma__get_variable_defs",
  ],
  ["upload the report to the s3 bucket", "aws__put_object"],
  ["show the cloudwatch logs of the checkout lambda", "aws__get_function_logs"],
  ["how much did aws cost us last month", "aws__get_cost_and_usage"],
  ["restart the api deployment in kubernetes", "kubernetes__rollout_restart"],
  ["scale the worker deployment to 5 replicas", "kubernetes__scale_deployment"],
  ["what do the logs of the payment pod say", "kubernetes__get_pod_logs"],
  [
    "how long does it take to drive from Berlin to Hamburg? travel time",
    "maps__distance_matrix",
  ],
  ["what is the weather in Lisbon", "maps__current_weather"],
];

/** The same, but without the words that the tool is described with. */
export const looseTasks: [message: string, tool: string][] = [
  ["tell everyone on slack that we shipped", "slack__post_message"],
  ["did anyone on slack mention the outage?", "slack__search_messages"],
  ["file a bug in jira: export button does nothing", "jira__create_issue"],
  ["close jira PROJ-9, it is done", "jira__transition_issue"],
  ["jot this down in notion", "notion__create_page"],
  ["mail the report to sam", "gmail__send_email"],
  ["anything new in my inbox from the bank?", "gmail__search_emails"],
  ["book a meeting with Ben tomorrow at 10", "calendar__create_event"],
  ["am I busy on thursday afternoon?", "calendar__get_freebusy"],
  [
    "what is blowing up in production according to sentry",
    "sentry__find_errors",
  ],
  ["how many orders are in the database", "postgres__query"],
  ["give the customer their money back in stripe", "stripe__create_refund"],
  ["open localhost:3000 in the browser and look around", "browser__navigate"],
  [
    "the api pods in kubernetes keep crashing, find out why",
    "kubernetes__get_pod_logs",
  ],
  [
    "go back to the previous version of the deployment",
    "kubernetes__rollout_undo",
  ],
  ["what are we paying for aws", "aws__get_cost_and_usage"],
  ["is it going to rain in Oslo", "maps__current_weather"],
  ["find a good pizza place near the office", "maps__search_places"],
  ["make our button look like the one in figma", "figma__get_design_context"],
  [
    "is the PR ready to merge, are the github checks green",
    "github__get_pull_request_status",
  ],
];

/** For these the built-in tools are enough. */
export const codeTasks: string[] = [
  "fix the typo in the readme",
  "why does the build fail?",
  "refactor src/app.ts into smaller functions",
  "add a test for the parser",
  "hello",
  "explain this function",
  "rename the variable user to account",
  "commit this",
  "the login form does not validate the email field, fix it",
  "make the header sticky on small screens",
  "why is this loop slow",
  "update the dependencies and run the tests",
  "write a function that parses dates",
  "remove dead code from the utils folder",
  "add dark mode",
];
